#!/usr/bin/env node
// Browser remote suite (remote lane, D34 / D45; native/docs/lanes/REMOTE.md §2.5, §4).
//   node test/phase2/remote/run.mjs
// 1. Old browsers: app/remote/index.html's script parses as ES5 (acorn, ecmaVersion 5) and uses none of the newer
//    APIs listed below; its CSS uses no custom properties, flex or grid; it loads nothing from anywhere else.
// 2. Chromium (Playwright) against the real server: rig-remote-dev (native/core/tools/hostkit/remote_dev.cpp, the
//    rig_remote server on stdin/stdout). Built on demand with CMake into native/core/build/remote-dev when
//    RIG_REMOTE_DEV is not set; without CMake the browser part is skipped (reported, not failed).
//    RIG_PW_BROWSER=webkit (full remote §9 step 10, CI's remote-webkit job) drives WebKit instead; the three cases
//    that send raw touches through CDP (B1, R1 + R3, Q2) print a SKIP line there (../pw-browser.mjs).
// Screenshots → test/phase2/remote/screenshots/ (git-ignored).
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as acorn from 'acorn';
import { launch, chromiumOnly, skippedNote, IS_WEBKIT, BROWSER } from '../pw-browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const PAGE = path.join(ROOT, 'app/remote/index.html');
const SHOTS = path.join(HERE, 'screenshots');
const VERBOSE = !!process.env.VERBOSE;
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let current = ''; // the running test: each console error says which one logged it
const T = async (name, fn) => {
  const t0 = Date.now();
  current = name;
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  ✗ ${name}\n      ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

// ---- 1. old-browser checks (no browser needed)
const html = fs.readFileSync(PAGE, 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');

/** APIs missing from Safari on iOS 7 (or 9) that ES5 parsing can't catch. [pattern, why] */
const BANNED = [
  [/\bfetch\s*\(/, 'fetch (iOS 10.3+)'], [/\bPromise\b/, 'Promise (iOS 8+)'], [/\.classList\b/, 'classList (partial)'],
  [/\bObject\.(assign|entries|values)\b/, 'Object.assign/entries/values'], [/\bArray\.(from|of)\b/, 'Array.from/of'],
  [/\.(includes|startsWith|endsWith|padStart|padEnd|repeat|find|findIndex|fill)\s*\(/, 'ES2015+ method'],
  [/\bnew\s+(Map|Set|WeakMap|WeakSet|Proxy|URL|URLSearchParams|AbortController)\b/, 'ES2015+/new web API'],
  [/\bSymbol\b/, 'Symbol'], [/\bqueueMicrotask\b|\brequestIdleCallback\b/, 'newer scheduling API'],
  [/\.closest\s*\(|\.matches\s*\(|\.append\s*\(|\.prepend\s*\(|\.remove\s*\(\s*\)/, 'newer DOM method'],
  [/addEventListener\([^)]*,\s*\{/, 'addEventListener options object'], [/\bconsole\.(error|warn)\b/, 'console noise'],
  [/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write/, 'HTML injection sink (names come from the Mac)'],
  [/\beval\s*\(|new\s+Function\b/, 'eval'],
];

await T('ES5: one inline script, parses with acorn ecmaVersion 5', async () => {
  assert.equal(scripts.length, 1, 'exactly one <script>');
  assert.ok(!/\bsrc\s*=/.test(scripts[0][1]), 'inline, no src');
  const src = scripts[0][2];
  acorn.parse(src, { ecmaVersion: 5, sourceType: 'script' });
  // and the parse really is strict about it: the same text with one ES2015 line fails
  assert.throws(() => acorn.parse(`${src}\nconst x = () => 1;`, { ecmaVersion: 5 }));
});

await T('old browsers: no post-ES5 APIs, no HTML sinks, nothing loaded from elsewhere', async () => {
  const src = scripts[0][2].replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [re, why] of BANNED) assert.ok(!re.test(src), `script uses ${why}: ${re}`);
  assert.ok(!/<link\b/i.test(html), 'no <link>');
  assert.ok(!/<(img|iframe|object|embed|video|audio)\b/i.test(html), 'no external media');
  assert.ok(!/https?:\/\//i.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'no absolute URLs');
  assert.ok(!/@import|@font-face|url\(/i.test(styles), 'no CSS imports, fonts or url()');
  assert.ok(!/var\(--|--[a-z-]+\s*:/i.test(styles), 'no CSS custom properties (iOS 9.3+)');
  assert.ok(!/display:\s*(flex|grid|inline-flex)/i.test(styles), 'no flex/grid (iOS 7 needs prefixes)');
  assert.ok(/<meta charset="utf-8">/i.test(html));
  // Q5: a limit on purpose (old phones on church Wi-Fi load it once; it was 32 KB until the review fixes took it to
  // 33 KB, then 40). PHONECARD (D92) took it to 56: a plugin's card with its own slider, and the CSP allows one file.
  // Raise it again only for a reason, never to fit a comment.
  assert.ok(Buffer.byteLength(html) < 56 * 1024, `small (${Buffer.byteLength(html)} bytes)`);
});

// ---- 2. Chromium against the real server
function findDevHost() {
  if (process.env.RIG_REMOTE_DEV) return process.env.RIG_REMOTE_DEV;
  const core = path.join(ROOT, 'native/core');
  for (const d of fs.readdirSync(core).filter((n) => n.startsWith('build')).sort()) {
    for (const sub of ['', 'remote-dev', 'release', 'debug', 'dev-remote']) {
      const p = path.join(core, d, sub, 'rig-remote-dev');
      if (fs.existsSync(p)) return p;
    }
  }
  if (spawnSync('cmake', ['--version']).status !== 0) return null;
  const dir = path.join(core, 'build/remote-dev');
  console.log('  … building rig-remote-dev (cmake, once)');
  const cfg = spawnSync('cmake', ['-S', core, '-B', dir, '-DCMAKE_BUILD_TYPE=Release',
    ...(spawnSync('ninja', ['--version']).status === 0 ? ['-G', 'Ninja'] : [])], { stdio: VERBOSE ? 'inherit' : 'ignore' });
  if (cfg.status !== 0) return null;
  const b = spawnSync('cmake', ['--build', dir, '--target', 'rig-remote-dev', '-j', '2'], { stdio: VERBOSE ? 'inherit' : 'ignore' });
  const p = path.join(dir, 'rig-remote-dev');
  return b.status === 0 && fs.existsSync(p) ? p : null;
}

/** rig-remote-dev as the Mac: lines in (state/code/forget/info), commands out. */
async function startHost(extra = []) {
  const bin = findDevHost();
  if (!bin) return null;
  const child = spawn(bin, ['--page', PAGE, '--any-port', ...extra], { stdio: ['pipe', 'pipe', 'inherit'] });
  const cmds = [];
  let lastInfo = null;
  const waiters = [];
  const rl = readline.createInterface({ input: child.stdout });
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  rl.on('line', (line) => {
    if (VERBOSE) console.log(`   [host] ${line}`);
    if (line.startsWith('ready ')) resolveReady(Number(line.slice(6)));
    else if (line.startsWith('cmd ')) cmds.push(JSON.parse(line.slice(4)));
    else if (line.startsWith('info ')) lastInfo = JSON.parse(line.slice(5));
    for (const w of waiters.splice(0)) w();
  });
  const port = await Promise.race([ready, sleep(5000).then(() => null)]);
  assert.ok(port, 'rig-remote-dev did not start');
  const host = {
    port, cmds, child,
    send: (line) => child.stdin.write(`${line}\n`),
    async info() {
      lastInfo = null;
      host.send('info');
      for (let i = 0; i < 100 && !lastInfo; i++) await sleep(20);
      return lastInfo;
    },
    state: (over = {}) => host.send(`state ${JSON.stringify({ ...baseState(), ...over })}`),
    async takeCmds(n, ms = 3000) {
      const t0 = Date.now();
      while (cmds.length < n && Date.now() - t0 < ms) await sleep(20);
      return cmds.splice(0);
    },
    stop() {
      try { child.stdin.write('stop\n'); } catch { /* gone */ }
      setTimeout(() => child.kill('SIGKILL'), 1000).unref();
    },
  };
  return host;
}

function baseState() {
  return {
    v: 1, current: { id: 'a', name: 'Goodness of God', key: 'A' }, modes: [], master: 1, masterDb: 0, droneOn: false,
    droneKey: 'A', audio: 'running', latencyMs: 5, midi: { connected: false, name: null }, lowResource: false,
    recording: false, windowVisible: true, memoryMB: null, locked: false,
  };
}

let pw = null;
try {
  pw = await import('playwright');
} catch {
  pw = null;
}
const host = pw ? await startHost() : null;
let browser = null;
if (!host) {
  console.log(`  - browser tests SKIPPED: ${pw ? 'rig-remote-dev not built and no cmake' : 'no playwright'}`);
} else {
  browser = await launch(pw);
  console.log(`  (browser: ${BROWSER} ${browser.version()})`);
}
const origin = host ? `http://127.0.0.1:${host.port}` : '';
const errors = [];
async function newPage({ noWebSocket = false, allow401 = false, allow = null,
  viewport = { width: 375, height: 667 } } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  if (noWebSocket) await page.addInitScript(() => { window.WebSocket = undefined; });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (allow401 && /status of 40[13]/.test(m.text())) return;
    if (allow && allow.test(m.text())) return;
    errors.push(`${m.text()} @ ${m.location()?.url || '?'} [${current}]`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message} [${current}]`));
  return { ctx, page };
}
const textOf = (page, id) => page.$eval(`#${id}`, (el) => el.textContent);
const visible = (page, id) => page.$eval(`#${id}`, (el) => !/\bhidden\b/.test(el.className));
async function waitText(page, id, want, ms = 4000) {
  const t0 = Date.now();
  let got;
  while (Date.now() - t0 < ms) {
    got = await textOf(page, id);
    if (want instanceof RegExp ? want.test(got) : got === want) return got;
    await sleep(30);
  }
  throw new Error(`#${id}: wanted ${want}, got ${JSON.stringify(got)}`);
}

if (host) {
  await T('pair from the QR link: the code leaves the address bar; waiting, then the song from the Mac', async () => {
    const { ctx, page } = await newPage();
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`);
    await waitText(page, 'status', 'Waiting for the Mac…');
    assert.equal(new URL(page.url()).hash, '', 'the code is gone from the URL');
    assert.equal(await visible(page, 'main'), true);
    host.state();
    await waitText(page, 'song', 'Goodness of God');
    await waitText(page, 'status', 'Connected');
    assert.equal(await textOf(page, 'snap'), '—', 'no snapshots');
    assert.equal(await textOf(page, 'drone'), 'Drone: off');
    await page.screenshot({ path: path.join(SHOTS, 'remote.png') });
    const tok = await page.evaluate(() => localStorage.getItem('worship-rig.remote.token'));
    assert.match(tok, /^[0-9a-f]{32}$/);
    // a reload keeps the pairing
    await page.reload();
    await waitText(page, 'song', 'Goodness of God');
    await ctx.close();
  });

  await T('every button sends its bus command (tap = touch), with via remote', async () => {
    const { ctx, page } = await newPage();
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`);
    host.state({ scene: { n: 0, count: 3, name: 'Verse' } });
    await waitText(page, 'snap', 'Verse');
    host.cmds.splice(0);
    for (const id of ['prevSong', 'nextSong', 'prevSnap', 'nextSnap', 'drone', 'panic']) await page.tap(`#${id}`);
    const got = await host.takeCmds(6);
    assert.deepEqual(got, [
      { v: 1, type: 'prevSong', via: 'remote' }, { v: 1, type: 'nextSong', via: 'remote' },
      { v: 1, type: 'prevScene', via: 'remote' }, { v: 1, type: 'nextScene', via: 'remote' },
      { v: 1, type: 'droneToggle', on: true, via: 'remote' }, { v: 1, type: 'panic', via: 'remote' },
    ]);
    host.state({ droneOn: true, scene: { n: 1, count: 3 } });
    await waitText(page, 'drone', 'Drone: on');
    assert.equal(await textOf(page, 'snap'), 'Snapshot 2', 'an unnamed snapshot');
    await page.click('#drone'); // a mouse click works too (no double send from touch + click)
    assert.deepEqual(await host.takeCmds(1), [{ v: 1, type: 'droneToggle', on: false, via: 'remote' }]);
    await page.tap('#drone');
    await sleep(300);
    assert.equal(host.cmds.splice(0).length, 1, 'one tap, one command');
    host.state({ scene: { n: null, count: 3 } });
    await waitText(page, 'snap', 'As saved'); // UI-28: the song as saved (was "Song levels")
    await page.screenshot({ path: path.join(SHOTS, 'remote-drone-on.png') });
    await ctx.close();
  });

  await T('Lock: every button but PANIC is disabled and refused; unlocked again works', async () => {
    const { ctx, page } = await newPage();
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`);
    host.state({ locked: true });
    await page.waitForFunction(() => document.getElementById('nextSong').disabled);
    assert.equal(await visible(page, 'locked'), true);
    for (const id of ['prevSong', 'nextSong', 'prevSnap', 'nextSnap', 'drone']) {
      assert.equal(await page.$eval(`#${id}`, (el) => el.disabled), true, id);
    }
    host.cmds.splice(0);
    await page.tap('#nextSong', { force: true });
    await page.tap('#panic');
    assert.deepEqual(await host.takeCmds(1), [{ v: 1, type: 'panic', via: 'remote' }]);
    await sleep(200);
    assert.equal(host.cmds.length, 0, 'nothing else');
    // even a crafted request is refused by the server while locked
    const tok = await page.evaluate(() => localStorage.getItem('worship-rig.remote.token'));
    const r = await page.evaluate(async (t) => {
      const x = await fetch('/api/cmd', { method: 'POST', headers: { 'X-Rig-Token': t, 'Content-Type': 'application/json' },
        body: '{"cmd":"nextSong","id":"z1"}' });
      return x.json();
    }, tok);
    assert.deepEqual(r, { id: 'z1', ok: false, error: 'locked' });
    await page.screenshot({ path: path.join(SHOTS, 'remote-locked.png') });
    host.state({ locked: false });
    await page.waitForFunction(() => !document.getElementById('nextSong').disabled);
    await page.tap('#nextSong');
    assert.deepEqual(await host.takeCmds(1), [{ v: 1, type: 'nextSong', via: 'remote' }]);
    await ctx.close();
  });

  await T('names from the Mac are text, never markup', async () => {
    const { ctx, page } = await newPage();
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`);
    const evil = '<img src=x onerror="window.__pwned=1">';
    host.state({ current: { id: 'a', name: evil, key: 'A' }, scene: { n: 0, count: 1, name: '<b>x</b>' } });
    await waitText(page, 'song', evil);
    assert.equal(await textOf(page, 'snap'), '<b>x</b>');
    assert.equal(await page.evaluate(() => window.__pwned), undefined);
    assert.equal(await page.$$eval('img, b', (els) => els.length), 0);
    await ctx.close();
  });

  await T('typing a wrong code, then the right one', async () => {
    const { ctx, page } = await newPage({ allow401: true }); // the wrong code's 403 is logged by Chromium
    await page.goto(origin);
    assert.equal(await visible(page, 'pair'), true);
    const { code } = await host.info();
    const wrong = code === '000000' ? '000001' : '000000';
    await page.fill('#code', '12');
    await page.tap('#pairBtn');
    await waitText(page, 'pairNote', 'The code is 6 digits.');
    await page.fill('#code', wrong);
    await page.tap('#pairBtn');
    await waitText(page, 'pairNote', /not right/);
    await page.screenshot({ path: path.join(SHOTS, 'remote-pair.png') });
    await page.fill('#code', code); // reaching 6 digits sends it (S1: only a new code; Pair resends)
    await page.waitForFunction(() => !/hidden/.test(document.getElementById('main').className));
    await ctx.close();
  });

  await T('no WebSocket: long polling still shows changes and sends commands', async () => {
    const { ctx, page } = await newPage({ noWebSocket: true });
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`);
    host.state({ current: { id: 'b', name: 'Way Maker', key: 'E' } });
    await waitText(page, 'song', 'Way Maker');
    await waitText(page, 'status', 'Connected (slow mode)');
    const t0 = Date.now();
    host.state({ current: { id: 'c', name: 'Holy Forever', key: 'C' } });
    await waitText(page, 'song', 'Holy Forever');
    assert.ok(Date.now() - t0 < 1500, 'a long poll answers as soon as the Mac changes');
    host.cmds.splice(0);
    await page.tap('#nextSong');
    assert.deepEqual(await host.takeCmds(1), [{ v: 1, type: 'nextSong', via: 'remote' }]);
    await ctx.close();
  });

  await T('Forget phones: a WebSocket page and a polling page both go back to pairing', async () => {
    const a = await newPage({ allow401: true });
    const b = await newPage({ noWebSocket: true, allow401: true });
    const { code } = await host.info();
    await a.page.goto(`${origin}/#p=${code}`);
    await b.page.goto(`${origin}/#p=${code}`);
    host.state();
    await waitText(a.page, 'song', 'Goodness of God');
    await waitText(b.page, 'song', 'Goodness of God');
    host.send('forget');
    await a.page.waitForFunction(() => !/hidden/.test(document.getElementById('pair').className), null, { timeout: 5000 });
    await b.page.waitForFunction(() => !/hidden/.test(document.getElementById('pair').className), null, { timeout: 15000 });
    assert.match(await textOf(a.page, 'pairNote'), /isn’t paired any more/);
    await a.ctx.close();
    await b.ctx.close();
  });

  await T('the page answers with a strict CSP and no-store; a second site gets nothing', async () => {
    const { ctx, page } = await newPage();
    const res = await page.goto(origin);
    const h = res.headers();
    assert.match(h['content-security-policy'], /default-src 'none'/);
    assert.match(h['content-security-policy'], new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${host.port}`));
    assert.equal(h['cache-control'], 'no-store');
    assert.equal(h['x-frame-options'], 'DENY');
    await ctx.close();
  });

  // ---- UI skeptic regressions (B1, S1–S6, N1, N2, N10)

  /** A WebSocket proxy in the page's network: block new sockets, black-hole one, or delay the first auth. */
  async function wsProxy(page, mode) {
    mode.sockets = [];
    await page.routeWebSocket(/\/ws$/, (ws) => {
      const rec = { ws, blackhole: false, n: mode.sockets.length };
      mode.sockets.push(rec);
      if (mode.block) {
        ws.close({ code: 4999, reason: 'blocked' }).catch(() => {});
        return;
      }
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (rec.blackhole) return;
        if (mode.delayAuthMs && rec.n === 0 && /"auth"/.test(m)) {
          setTimeout(() => { try { server.send(m); } catch { /* closed */ } }, mode.delayAuthMs);
          return;
        }
        server.send(m);
      });
      server.onMessage((m) => { if (!rec.blackhole) ws.send(m); });
      server.onClose((code, reason) => { if (!rec.blackhole) ws.close({ code, reason }).catch(() => {}); });
    });
  }
  /**
   * WebKit's word for a socket the test broke on purpose (black-holed, or dropped by the proxy), which the page then
   * lets go of: "WebSocket connection to … failed: The operation couldn’t be completed. Socket is not connected"
   * (CI remote-webkit: S3 black-hole, S4 blip). Chromium logs nothing there, so the allowance is WebKit's only.
   */
  const WS_BROKEN = IS_WEBKIT ? /^WebSocket connection to .* failed: .*Socket is not connected/ : null;
  async function paired(opts = {}, h = host) {
    const p = await newPage(opts);
    if (opts.proxy) await wsProxy(p.page, opts.proxy);
    const { code } = await h.info();
    await p.page.goto(`http://127.0.0.1:${h.port}/#p=${code}`);
    return p;
  }
  /** Sample #status every 100 ms until `until()` or `ms`; returns every value seen. */
  async function watchStatus(page, until, ms) {
    const seen = [];
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const st = await textOf(page, 'status');
      if (seen[seen.length - 1] !== st) seen.push(st);
      if (await until()) break;
      await sleep(100);
    }
    return seen;
  }
  const LONG = 'What A Beautiful Name It Is (Hillsong Worship) – Live Extended Version With Spontaneous Worship';

  await chromiumOnly(T, 'B1: a scroll drag that starts on a button sends nothing; a tap still does',
    'CDP Input.dispatchTouchEvent (raw multi-finger touches): Chromium only', async () => {
    host.state({ current: { id: 'a', name: LONG, key: 'A' }, scene: { n: 0, count: 3, name: 'Verse' } });
    const { ctx, page } = await paired({ viewport: { width: 320, height: 372 } });
    await waitText(page, 'snap', 'Verse');
    const cdp = await ctx.newCDPSession(page);
    const centre = (id) => page.$eval(`#${id}`, (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const drag = async (id, dy, steps) => {
      const b = await centre(id);
      const pt = (y) => [{ x: b.x, y, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(b.y) });
      for (let i = 1; i <= steps; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(b.y + (dy * i) / steps) });
        await sleep(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(400);
    };
    host.cmds.splice(0);
    await drag('nextSong', -200, 10); // the skeptic's E3: a 200 px scroll up from "Song ▶"
    await drag('prevSnap', 15, 3); // a small wobble past the 10 px slop, no scroll
    await drag('panic', -60, 4);
    await sleep(300);
    assert.deepEqual(host.cmds.splice(0), [], 'a drag is a scroll, never a press');
    await page.evaluate(() => { document.getElementById('ctl').scrollTop = 0; });
    await sleep(200); // Q2: a touch right after a scroll stops it rather than pressing
    await page.tap('#nextSong');
    assert.deepEqual(await host.takeCmds(1), [{ v: 1, type: 'nextSong', via: 'remote' }]);
    await ctx.close();
  });

  await T('B1 + R2: PANIC on screen, the document never scrolls, nothing under the bar (6 sizes, Lock, note)',
    async () => {
      const SIZES = [[320, 372], [320, 460], [320, 521], [375, 553], [414, 622], [568, 212]];
      for (const locked of [false, true]) {
        host.state({ current: { id: 'a', name: LONG, key: 'A' }, locked,
          scene: { n: 0, count: 3, name: 'Bridge (soft, then build to the end)' } });
        for (const [width, height] of SIZES) {
          const { ctx, page } = await paired({ viewport: { width, height } });
          await waitText(page, 'snap', /^Bridge/);
          if (locked) await page.waitForFunction(() => !/hidden/.test(document.getElementById('locked').className));
          await page.evaluate(() => {
            document.getElementById('note').textContent = 'The Mac isn’t ready yet. A long note that could wrap';
          });
          const where = `${width}x${height} locked=${locked}`;
          const r = await page.evaluate(() => {
            const p = document.getElementById('panic').getBoundingClientRect();
            const hit = document.elementFromPoint(p.left + p.width / 2, p.bottom - 3); // its lowest strip too
            const ctl = document.getElementById('ctl');
            return { top: p.top, bottom: p.bottom, hit: hit && hit.id, doc: document.documentElement.scrollHeight,
              songH: document.getElementById('song').getBoundingClientRect().height,
              fits: ctl.scrollHeight <= ctl.clientHeight + 1, ctlBottom: ctl.getBoundingClientRect().bottom,
              bar: document.getElementById('bar').getBoundingClientRect().top };
          });
          assert.ok(r.top >= 0 && r.bottom <= height, `${where}: PANIC ${r.top}..${r.bottom} on screen`);
          assert.equal(r.hit, 'panic', `${where}: nothing covers PANIC`);
          assert.ok(r.doc <= height, `${where}: the document doesn't scroll (${r.doc} px)`);
          assert.ok(r.ctlBottom <= r.bar + 0.5, `${where}: the controls end above the bar`);
          assert.ok(r.songH <= 66, `${where}: the song name is at most 2 lines (${r.songH} px)`);
          if (height >= 460 && width < 568) assert.ok(r.fits, `${where}: the controls fit without scrolling`);
          assert.equal(await textOf(page, 'song'), LONG.slice(0, 80), 'the whole (cut) name is still the text');
          // the controls' own box scrolled to its end: Drone is fully visible and nothing covers it
          const last = await page.evaluate(() => {
            const ctl = document.getElementById('ctl');
            ctl.scrollTop = ctl.scrollHeight;
            const d = document.getElementById('drone').getBoundingClientRect();
            const hit = document.elementFromPoint(d.left + d.width / 2, d.bottom - 2);
            return { drone: d.bottom, bar: document.getElementById('bar').getBoundingClientRect().top,
              hit: hit && hit.id, y: window.scrollY };
          });
          assert.ok(last.drone <= last.bar + 0.5, `${where}: Drone clears the bar (${last.drone}, ${last.bar})`);
          assert.equal(last.hit, 'drone', `${where}: Drone can be pressed`);
          assert.equal(last.y, 0, `${where}: the window itself never scrolled`);
          if (width === 320 && height === 372) {
            await page.evaluate(() => { document.getElementById('ctl').scrollTop = 0; });
            await page.screenshot({ path: path.join(SHOTS, `remote-320x372${locked ? '-locked' : ''}.png`) });
          }
          if (width === 375) {
            await page.screenshot({ path: path.join(SHOTS, `remote-375x553${locked ? '-L' : ''}.png`) });
          }
          await ctx.close();
        }
      }
      host.state();
    });

  /** CDP touch helpers: fingers by id; each call sends the full set of fingers still down. */
  function touchPad(cdp) {
    const down = new Map();
    const pts = () => [...down.entries()].map(([id, p]) => ({ x: p.x, y: p.y, id, radiusX: 5, radiusY: 5, force: 1 }));
    return {
      async start(id, x, y) {
        down.set(id, { x, y });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts() });
      },
      async move(id, x, y) {
        down.set(id, { x, y });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts() });
      },
      async end(id) {
        down.delete(id);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: pts() });
      },
    };
  }
  const centreOf = (page, id) => page.$eval(`#${id}`, (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom };
  });

  await chromiumOnly(T, 'R1 + R3: a resting thumb blocks no tap; PANIC survives a slide; a pinch on a button: nothing',
    'CDP Input.dispatchTouchEvent (raw multi-finger touches): Chromium only', async () => {
    host.state({ scene: { n: 0, count: 3, name: 'Verse' } });
    const { ctx, page } = await paired({ viewport: { width: 375, height: 553 } });
    await waitText(page, 'status', 'Connected');
    const pad = touchPad(await ctx.newCDPSession(page));
    const p = await centreOf(page, 'panic');
    const n = await centreOf(page, 'nextSong');
    const settle = () => sleep(500);
    host.cmds.splice(0);
    // the skeptic's n1: a thumb resting at the screen's edge, then a tap on PANIC, then on Song ▶
    await pad.start(1, 3, 200);
    await pad.start(2, p.x, p.y);
    await pad.end(2);
    await pad.start(3, n.x, n.y);
    await pad.end(3);
    await pad.end(1);
    await settle();
    assert.deepEqual(host.cmds.splice(0).map((c) => c.type), ['panic', 'nextSong']);
    await sleep(250); // past the Mac's PANIC coalescing (R7)
    // R3: a hurried PANIC that slides 14 px, and one lifted 15 px below the button: both count
    await pad.start(1, p.x, p.y - 10);
    await pad.move(1, p.x, p.y + 4);
    await pad.end(1);
    await sleep(300);
    await pad.start(1, p.x, p.y);
    await pad.move(1, p.x + 30, p.bottom + 15);
    await pad.end(1);
    await settle();
    assert.deepEqual(host.cmds.splice(0).map((c) => c.type), ['panic', 'panic']);
    // …but a lift far away (60 px above the button) is not a press
    await pad.start(1, p.x, p.y);
    await pad.move(1, p.x, p.top - 60);
    await pad.end(1);
    // two fingers on the same Song ▶ (a pinch): nothing; a 14 px slide on Song ▶: nothing
    await pad.start(1, n.x - 10, n.y);
    await pad.start(2, n.x + 10, n.y);
    await pad.end(2);
    await pad.end(1);
    await pad.start(1, n.x, n.y - 7);
    await pad.move(1, n.x, n.y + 7);
    await pad.end(1);
    await settle();
    assert.deepEqual(host.cmds.splice(0), []);
    await ctx.close();
    host.state();
  });

  await T('R4: a pause in the page\'s timers (30 s, 60 s) doesn\'t drop a live WebSocket', async () => {
    for (const gap of [30000, 60000]) {
      const { ctx, page } = await newPage();
      await page.clock.install();
      let opens = 0;
      page.on('websocket', () => { opens += 1; });
      const { code } = await host.info();
      await page.goto(`${origin}/#p=${code}`);
      await waitText(page, 'status', 'Connected');
      await sleep(1500);
      await page.clock.fastForward(gap); // every due timer fires once, as after a suspension or a throttled minute
      const seen = await watchStatus(page, async () => false, 2500);
      assert.deepEqual(seen, ['Connected'], `${gap} ms: the status stayed`);
      assert.equal(opens, 1, `${gap} ms: no reconnect`);
      await ctx.close();
    }
  });

  await T('R6: a command\'s last same-id retry lands while the Mac still remembers the id', async () => {
    const num = (re, text) => Number((re.exec(text) || [])[1]);
    const page = scripts[0][2];
    const svc = fs.readFileSync(path.join(ROOT, 'native/core/src/hostkit/remote_service.h'), 'utf8');
    const dedupe = num(/dedupeMs = (\d+);/, svc);
    const [ack, cmd, tries, retry] = ['WS_ACK_MS', 'CMD_MS', 'CMD_TRIES', 'CMD_RETRY_MS']
      .map((k) => num(new RegExp(`var ${k} = (\\d+);`), page));
    assert.ok(dedupe > 0 && ack > 0 && cmd > 0 && tries > 0 && retry > 0, 'constants found');
    const last = ack + tries * (cmd + retry);
    assert.ok(last < dedupe - 1000, `last copy at ${last} ms vs dedupe ${dedupe} ms`);
  });

  await T('R7 / Q3: a burst of PANICs collapses while one is queued, all acked; a later one always goes', async () => {
    const { ctx, page } = await paired();
    await waitText(page, 'status', /^Connected/);
    await sleep(300);
    host.cmds.splice(0);
    await page.evaluate(() => {
      const click = () => document.getElementById('panic').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      click();
      click();
      click();
    });
    await sleep(400);
    // how many of 3 back-to-back copies share one turn of the Mac's loop is timing; the rule itself is unit-tested
    const burst = host.cmds.splice(0).map((c) => c.type);
    assert.ok(burst.length >= 1 && burst.length <= 3 && burst.every((t) => t === 'panic'), JSON.stringify(burst));
    await page.evaluate(() => {
      document.getElementById('panic').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await sleep(400);
    assert.deepEqual(host.cmds.splice(0).map((c) => c.type), ['panic'], 'the previous ones were handed out');
    assert.equal(await textOf(page, 'note'), '', 'every press was acked ok');
    await ctx.close();
  });

  await T('R10: a paired phone opening an old QR link stays paired (no pair screen)', async () => {
    const h4 = await startHost(); // its own failure count: the other tests' wrong codes come from this IP too
    try {
      h4.state();
      const { ctx, page } = await paired({ allow401: true }, h4);
      await waitText(page, 'status', /^Connected/);
      const { code } = await h4.info();
      const wrong = code === '000000' ? '000001' : '000000';
      await page.goto('about:blank');
      await page.goto(`http://127.0.0.1:${h4.port}/#p=${wrong}`);
      await page.waitForFunction(() => !/hidden/.test(document.getElementById('main').className));
      await waitText(page, 'note', /QR code is old/);
      await waitText(page, 'status', 'Connected');
      assert.equal(await visible(page, 'pair'), false);
      assert.equal(new URL(page.url()).hash, '');
      await ctx.close();
    } finally {
      h4.stop();
    }
  });

  await T('N10: with no snapshots the snapshot buttons are disabled and send nothing', async () => {
    host.state();
    const { ctx, page } = await paired();
    await waitText(page, 'song', 'Goodness of God');
    assert.equal(await page.$eval('#prevSnap', (el) => el.disabled), true);
    assert.equal(await page.$eval('#nextSnap', (el) => el.disabled), true);
    host.cmds.splice(0);
    await page.tap('#nextSnap', { force: true });
    await page.click('#prevSnap', { force: true });
    await sleep(300);
    assert.deepEqual(host.cmds.splice(0), []);
    await ctx.close();
  });

  await T('S1: one typed wrong code is sent once, whatever keys follow; Pair sends it again', async () => {
    const { ctx, page } = await newPage({ allow401: true });
    let pairs = 0;
    page.on('request', (r) => { if (r.url().endsWith('/api/pair')) pairs += 1; });
    await page.goto(origin);
    const { code } = await host.info();
    const wrong = code === '000000' ? '000001' : '000000';
    await page.click('#code');
    await page.keyboard.type(wrong, { delay: 30 });
    await waitText(page, 'pairNote', /not right/);
    for (const k of ['7', 'ArrowLeft', 'Enter', '8', 'Shift', 'Backspace']) {
      await page.keyboard.press(k);
      await sleep(150);
    }
    await page.keyboard.type(wrong.slice(-1)); // back to the same 6 digits: still not resent
    await sleep(400);
    assert.equal(pairs, 1, 'one POST /api/pair');
    await page.tap('#pairBtn');
    await waitText(page, 'pairNote', /not right/);
    await sleep(200);
    assert.equal(pairs, 2, 'Pair resends');
    await page.fill('#code', code);
    await page.waitForFunction(() => !/hidden/.test(document.getElementById('main').className));
    assert.equal(pairs, 3);
    assert.notEqual(await page.evaluate(() => document.activeElement && document.activeElement.id), 'code',
      'R8: no focus (and no keyboard) left in the hidden field');
    await ctx.close();
  });

  await T('S2 + S6: no state yet: the poll waits (no loop); the Mac\'s page going away: waiting again', async () => {
    const h2 = await startHost();
    try {
      const { ctx, page } = await paired({ noWebSocket: true }, h2);
      let polls = 0;
      page.on('request', (r) => { if (r.url().includes('/api/state')) polls += 1; });
      await waitText(page, 'status', 'Waiting for the Mac…');
      await sleep(3000);
      assert.ok(polls <= 2, `${polls} /api/state requests in 3 s (was 63)`);
      h2.state();
      await waitText(page, 'song', 'Goodness of God');
      await waitText(page, 'status', 'Connected (slow mode)');
      // S6: the Mac's page reloads (rig_remote_clear_state): not "Connected" with a stale song
      h2.send('clear');
      await waitText(page, 'status', 'Waiting for the Mac…');
      assert.equal(await textOf(page, 'song'), '—');
      assert.equal(await page.$eval('#nextSong', (el) => el.disabled), true);
      polls = 0;
      await sleep(1500);
      assert.ok(polls <= 1, `${polls} polls while not ready`);
      h2.state();
      await waitText(page, 'song', 'Goodness of God');
      await ctx.close();
      // and over the WebSocket
      const b = await paired({}, h2);
      await waitText(b.page, 'status', 'Connected');
      h2.send('clear');
      await waitText(b.page, 'status', 'Waiting for the Mac…');
      await b.ctx.close();
    } finally {
      h2.stop();
    }
  });

  await T('S3: a black-holed WebSocket stops reading "Connected" and reconnects', async () => {
    const proxy = {};
    const { ctx, page } = await paired({ proxy, allow: WS_BROKEN });
    await waitText(page, 'status', 'Connected');
    proxy.sockets[0].blackhole = true; // Wi-Fi gone silently: no FIN, no RST
    const t0 = Date.now();
    host.state({ current: { id: 'z', name: 'New Song', key: 'G' } });
    const seen = await watchStatus(page, async () => (await textOf(page, 'song')) === 'New Song', 40000);
    const took = Date.now() - t0;
    assert.ok(seen.includes('Reconnecting…'), `status went ${JSON.stringify(seen)}`);
    assert.equal(await textOf(page, 'song'), 'New Song', 'a new socket brought the change');
    assert.ok(took < 32000, `noticed and reconnected in ${took} ms`);
    await waitText(page, 'status', 'Connected');
    assert.ok(proxy.sockets.length >= 2);
    await ctx.close();
    host.state();
  });

  await T('S3: a command nobody answers is retried with the same id, and the status turns red', async () => {
    const { ctx, page } = await paired({ noWebSocket: true });
    await waitText(page, 'status', 'Connected (slow mode)');
    const bodies = [];
    let hang = true;
    await page.route('**/api/cmd', (route) => {
      bodies.push(JSON.parse(route.request().postData()));
      if (hang) return; // never answered (no RST)
      route.continue();
    });
    host.cmds.splice(0);
    await page.tap('#panic');
    await waitText(page, 'status', 'Reconnecting…', 12000);
    await sleep(1000);
    assert.ok(bodies.length >= 2, `${bodies.length} tries`);
    assert.equal(new Set(bodies.map((b) => b.id)).size, 1, 'the same id every time');
    hang = false;
    assert.deepEqual(await host.takeCmds(1, 12000), [{ v: 1, type: 'panic', via: 'remote' }]);
    await page.unroute('**/api/cmd');
    await waitText(page, 'status', 'Connected (slow mode)', 15000);
    await ctx.close();
  });

  await T('S4: a WebSocket blip: back to green at once, and back on the WebSocket within ~30 s', async () => {
    const proxy = {};
    const { ctx, page } = await paired({ proxy, allow: WS_BROKEN });
    await waitText(page, 'status', 'Connected');
    proxy.block = true;
    await proxy.sockets[0].ws.close({ code: 4999, reason: 'drop' });
    await sleep(4500);
    proxy.block = false;
    // HTTP worked all along, so the page may poll meanwhile, but the status is right again soon
    await waitText(page, 'status', /^Connected/, 6000);
    const n = proxy.sockets.length;
    await waitText(page, 'status', 'Connected', 40000); // the WebSocket again, not "slow mode" for good
    assert.ok(proxy.sockets.length > n || n >= 2, 'it tried the WebSocket again');
    const t0 = Date.now();
    host.state({ current: { id: 'q', name: 'Pushed', key: 'D' } });
    await waitText(page, 'song', 'Pushed');
    assert.ok(Date.now() - t0 < 1000);
    await ctx.close();
    host.state();
  });

  await T('S4: Wi-Fi off for a few seconds: back on the WebSocket and green at once, never stuck polling', async () => {
    // the stand-in for a refused socket (port 9) is outside the CSP: it fails before opening, as a dead network does
    // route.abort('internetdisconnected') is logged in each engine's own words: Chromium's
    // net::ERR_INTERNET_DISCONNECTED, WebKit's "Failed to load resource: The Internet connection appears to be
    // offline." (or "The network connection was lost."); a dropped WebSocket says "WebSocket connection to" in both
    const offline = IS_WEBKIT ? 'ERR_INTERNET_DISCONNECTED|appears to be offline|network connection was lost'
      : 'ERR_INTERNET_DISCONNECTED';
    const { ctx, page } = await newPage({ allow: new RegExp(`${offline}|WebSocket connection to|violates the`) });
    await page.addInitScript((webkit) => {
      const Real = window.WebSocket;
      window.__wsDown = false;
      window.__socks = [];
      window.WebSocket = function (url) {
        let s;
        if (window.__wsDown && webkit) {
          // WebKit logs "WebSocket port 9 blocked" as a script error (Playwright: a pageerror; CI remote-webkit,
          // twice), before any catch: there the refusal is a socket closed before it opens
          s = new Real(url);
          s.close();
        } else {
          s = new Real(window.__wsDown ? 'ws://127.0.0.1:9/' : url); // refused: never opens
        }
        window.__socks.push(s);
        return s;
      };
      window.WebSocket.prototype = Real.prototype;
    }, IS_WEBKIT);
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`);
    await waitText(page, 'status', 'Connected');
    await page.route('**/api/**', (r) => r.abort('internetdisconnected'));
    await page.evaluate(() => {
      window.__wsDown = true;
      window.__socks.forEach((s) => s.close());
    });
    const seen = await watchStatus(page, async () => false, 4500);
    await page.evaluate(() => { window.__wsDown = false; });
    await page.unroute('**/api/**');
    const t0 = Date.now();
    seen.push(...await watchStatus(page, async () => (await textOf(page, 'status')) === 'Connected', 10000));
    assert.equal(await textOf(page, 'status'), 'Connected', `status went ${JSON.stringify(seen)}`);
    assert.ok(Date.now() - t0 < 7000, `green ${Date.now() - t0} ms after the network came back`);
    assert.ok(!seen.some((x) => /slow mode/.test(x)), 'never fell back to polling for a network outage');
    assert.ok(seen.includes('Reconnecting…'));
    await ctx.close();
  });

  await T('S5: a WebSocket auth slower than the Mac allows: 4002, the page reconnects (not "pair again")', async () => {
    const h3 = await startHost(['--ws-auth-ms', '400']);
    try {
      h3.state();
      const proxy = { delayAuthMs: 700 };
      const { ctx, page } = await paired({ proxy }, h3);
      await waitText(page, 'song', 'Goodness of God');
      await waitText(page, 'status', 'Connected', 8000);
      assert.equal(await visible(page, 'pair'), false);
      assert.ok(proxy.sockets.length >= 2, 'a second socket');
      await ctx.close();
    } finally {
      h3.stop();
    }
  });

  await T('N1: PANIC right after a burst of taps reaches the Mac; a 429 is retried with the same id', async () => {
    host.state({ scene: { n: 0, count: 3, name: 'Verse' } });
    for (const noWebSocket of [false, true]) {
      // a burst over HTTP opens more than 4 connections: the server resets the oldest (retried, same id). WebKit
      // says it in its own words (CI remote-webkit): "WebSocket connection to … failed: The operation couldn’t be
      // completed. Socket is not connected" and "Failed to load resource: The network connection was lost."
      const allow = IS_WEBKIT ? /status of 429|Socket is not connected|network connection was lost/
        : /status of 429|ERR_CONNECTION_RESET|ERR_SOCKET_NOT_CONN|ERR_EMPTY_RESPONSE/; // the last: seen on a busy Mac
      const { ctx, page } = await paired({ noWebSocket, allow });
      await waitText(page, 'status', /^Connected/);
      await sleep(2200); // a full bucket
      host.cmds.splice(0);
      await page.evaluate(() => {
        const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        for (let i = 0; i < 24; i++) click(document.getElementById('nextSnap'));
        click(document.getElementById('panic'));
      });
      const t0 = Date.now();
      while (!host.cmds.some((c) => c.type === 'panic') && Date.now() - t0 < 3000) await sleep(20);
      const took = Date.now() - t0;
      assert.ok(host.cmds.some((c) => c.type === 'panic'), `PANIC arrived (${noWebSocket ? 'poll' : 'ws'})`);
      assert.ok(took < 800, `PANIC took ${took} ms (was 1521 over the WebSocket)`);
      await ctx.close();
    }
    // the per-IP limit (or anything else) answers PANIC 429: the page tries the same id again shortly
    const { ctx, page } = await paired({ noWebSocket: true, allow: /status of 429/ });
    await waitText(page, 'status', /^Connected/);
    const ids = [];
    await page.route('**/api/cmd', (route) => {
      const b = JSON.parse(route.request().postData());
      ids.push(b.id);
      if (ids.length === 1) {
        return route.fulfill({ status: 429, contentType: 'application/json', headers: { 'Retry-After': '1' },
          body: '{"error":"rate-limited"}' });
      }
      return route.continue();
    });
    host.cmds.splice(0);
    await page.tap('#panic');
    assert.deepEqual(await host.takeCmds(1, 3000), [{ v: 1, type: 'panic', via: 'remote' }]);
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1], 'the same id');
    await ctx.close();
    host.state();
  });

  await T('N2: the QR link opened in a tab already on the pair screen pairs, and the code leaves the URL', async () => {
    const { ctx, page } = await newPage();
    await page.goto(origin);
    assert.equal(await visible(page, 'pair'), true);
    const { code } = await host.info();
    await page.goto(`${origin}/#p=${code}`); // fragment-only: no reload, only hashchange
    await page.waitForFunction(() => !/hidden/.test(document.getElementById('main').className));
    assert.equal(new URL(page.url()).hash, '');
    await waitText(page, 'song', 'Goodness of God');
    await ctx.close();
  });

  await chromiumOnly(T, 'Q2: a touch that stops a scroll of the controls, or that they scroll under, presses nothing',
    'CDP Input.dispatchTouchEvent (raw multi-finger touches): Chromium only', async () => {
    host.state({ current: { id: 'a', name: LONG, key: 'A' }, scene: { n: 0, count: 3, name: 'Verse' } });
    const { ctx, page } = await paired({ viewport: { width: 320, height: 372 } });
    await waitText(page, 'snap', 'Verse');
    const pad = touchPad(await ctx.newCDPSession(page));
    const ctlTop = (y) => page.evaluate((v) => { document.getElementById('ctl').scrollTop = v; }, y);
    host.cmds.splice(0);
    // a fling still moving: a scroll event just now, then the finger lands on Song ▶ and lifts
    await ctlTop(0);
    await sleep(300);
    await ctlTop(25);
    await sleep(20);
    let n = await centreOf(page, 'nextSong');
    await pad.start(1, n.x, n.y);
    await pad.end(1);
    // the controls scroll under a resting finger (momentum ends during the touch)
    await sleep(300);
    n = await centreOf(page, 'nextSong');
    await pad.start(1, n.x, n.y);
    await sleep(200);
    await ctlTop(5);
    await sleep(200);
    await pad.end(1);
    await sleep(400);
    assert.deepEqual(host.cmds.splice(0), [], 'neither is a press');
    // all still: a plain tap works
    await sleep(300);
    n = await centreOf(page, 'nextSong');
    await pad.start(1, n.x, n.y);
    await pad.end(1);
    assert.deepEqual(await host.takeCmds(1), [{ v: 1, type: 'nextSong', via: 'remote' }]);
    // Q1: the controls' box is always 1 px taller than itself (old iOS sets up a touch scroller only if it overflows)
    const fit = await paired({ viewport: { width: 375, height: 667 } });
    await waitText(fit.page, 'song', LONG.slice(0, 80));
    assert.equal(await fit.page.$eval('#ctl', (c) => c.scrollHeight - c.clientHeight), 1);
    await fit.ctx.close();
    await ctx.close();
    host.state();
  });

  await T('Q4: an old token failing doesn\'t drop the newer one another tab stored; the page uses the newer one',
    async () => {
      const h5 = await startHost();
      try {
        h5.state();
        const { ctx, page } = await paired({}, h5);
        await waitText(page, 'status', 'Connected');
        let opens = 0;
        page.on('websocket', () => { opens += 1; });
        const { code } = await h5.info();
        // another tab pairs this phone again and stores T2; then one more pairing fills the 8-token limit, which
        // evicts this tab's token, T1 (the least recently used)
        const t2 = await page.evaluate(async (c) => {
          const pairOnce = async () => (await (await fetch('/api/pair', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) })).json()).token;
          let tok = null;
          for (let i = 0; i < 7; i++) tok = await pairOnce();
          localStorage.setItem('worship-rig.remote.token', tok);
          await pairOnce();
          return tok;
        }, code);
        // T1's socket gets 4001; the page goes on with T2 instead of the pair screen
        await waitText(page, 'status', /Reconnecting|Connecting|Connected/);
        await sleep(1500);
        await waitText(page, 'status', 'Connected', 5000);
        assert.equal(await visible(page, 'pair'), false);
        assert.ok(opens >= 1, 'T1\'s socket was closed and a new one opened');
        assert.equal(await page.evaluate(() => localStorage.getItem('worship-rig.remote.token')), t2);
        await ctx.close();
      } finally {
        h5.stop();
      }
    });

  await T('zero console errors across the suite', async () => {
    // every one, in the log: the failure's stack shows only its first lines (CI remote-webkit cut the list at 4)
    for (const e of errors) console.log(`      console error: ${e}`);
    assert.deepEqual(errors, []);
  });
}

if (browser) await browser.close();
if (host) {
  host.stop();
  // PHONECARD (D92): a playing plugin's card on this page
  const c = spawnSync(process.execPath, [path.join(HERE, 'cards.mjs')], { stdio: 'inherit', timeout: 240000 });
  results.push({ name: 'cards.mjs', ok: c.status === 0 });
}
const failed = results.filter((r) => !r.ok);
console.log(`\nremote: ${results.length - failed.length}/${results.length} passed${skippedNote()}`);
process.exit(failed.length ? 1 : 0);
