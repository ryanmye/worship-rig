#!/usr/bin/env node
// Full remote, end to end (D49; native/docs/lanes/REMOTE-FULL.md §6 "Playwright, fake Mac", §9 steps 4–5):
//   node test/phase2/remote-full/run.mjs
// The real native server (rig-remote-dev --v2 --static app: the hidden v2 switch with the static route) between a
// Playwright Chromium page loading the full page from it and a fake Mac: app/js/remote-host.js over a real store and
// the real controller (a fake engine), wired as 40-bus.js will wire it. Cases: `/` detects and goes to /full/ with
// the code; the page pairs with it, is Control, sees the snapshot; asks for full access, the check number on the page
// is the one in Settings' info, Allow (rig-remote-dev `allow <device> <check>`) makes it Full access; Next reaches
// the Mac's controller and the patch brings the new song back; dropped to Control under the Mac's Lock, Next is
// refused and PANIC still gets through; Remove: the page never pairs again by itself, not even from a QR link
// reloaded with the code; /basic/ is the D34 page. Zero console errors, no HTTP ≥ 400.
// rig-remote-dev: RIG_REMOTE_DEV=<path>, else the first built under native/core/build*/ (else built once with
// CMake into native/core/build/remote-dev). Browsers: PLAYWRIGHT_BROWSERS_PATH (the cloud box: /home/claude/pw).
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeDoc } from '../../phase1/shell/helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const APP = path.join(ROOT, 'app');
const BASIC = path.join(APP, 'remote/index.html');
const VERBOSE = !!process.env.VERBOSE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const results = [];
const T = async (name, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ name, ok: false, err });
    const stack = String(err && err.stack ? err.stack : err).split('\n').slice(0, 10);
    console.log(`  ✗ ${name}\n      ${stack.join('\n      ')}`);
  }
};

function findDevHost() {
  if (process.env.RIG_REMOTE_DEV) return process.env.RIG_REMOTE_DEV;
  const core = path.join(ROOT, 'native/core');
  for (const d of fs.readdirSync(core).filter((n) => n.startsWith('build')).sort()) {
    for (const sub of ['', 'remote-dev', 'dev-remote', 'release', 'debug']) {
      const p = path.join(core, d, sub, 'rig-remote-dev');
      if (fs.existsSync(p)) return p;
    }
  }
  if (spawnSync('cmake', ['--version']).status !== 0) return null;
  const dir = path.join(core, 'build/remote-dev');
  console.log('  … building rig-remote-dev (cmake, once)');
  const cfg = spawnSync('cmake', ['-S', core, '-B', dir, '-DCMAKE_BUILD_TYPE=Release'], { stdio: VERBOSE ? 'inherit'
    : 'ignore' });
  if (cfg.status !== 0) return null;
  const b = spawnSync('cmake', ['--build', dir, '--target', 'rig-remote-dev', '-j', '2'], { stdio: VERBOSE ? 'inherit'
    : 'ignore' });
  const p = path.join(dir, 'rig-remote-dev');
  return b.status === 0 && fs.existsSync(p) ? p : null;
}

const busState = (locked) => ({
  v: 1, current: { id: 'a', name: 'A', key: 'D' }, modes: [], master: 1, masterDb: 0, droneOn: false, droneKey: 'D',
  audio: 'running', latencyMs: 5, midi: { connected: false, name: null }, lowResource: false, recording: false,
  windowVisible: true, memoryMB: null, locked,
});

/** The fake Mac: rig-remote-dev's stdin / stdout around remote-host, a real store and the real controller. */
async function startMac(bin) {
  const child = spawn(bin, ['--any-port', '--v2', '--static', APP, '--build', 'e2e1', '--page', BASIC],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const send = (line) => child.stdin.write(`${line}\n`);
  const store = makeStore();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const engine = fakeEngine();
  engine.listInstruments = () => [{ id: 'piano', name: 'Piano', type: 'sampler', category: 'keys' }];
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null });
  await ctl.start();
  const actions = [];
  ctl.addEventListener('action', (e) => actions.push(e.detail && e.detail.type));
  const host = createRemoteHost({
    store, controller: ctl, engine,
    publish: (json) => send(`v2pub ${json}`),
    reply: (device, json) => send(`v2reply ${device} ${json}`),
    tierOf: () => 'trusted', // the server's stamp at hand-out decides (busv2-e2e does the same)
  });
  let info = null;
  const errors = [];
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (VERBOSE) console.log(`   [mac] ${line.slice(0, 300)}`);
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
  // the bus v1 state carries the Lock the server gates control devices with (as the Mac page publishes it)
  let locked = null;
  const pubState = () => {
    const l = !!store.get().settings.performLock;
    if (l === locked) return;
    locked = l;
    send(`state ${JSON.stringify(busState(l))}`);
  };
  store.subscribe(pubState);
  pubState();
  return {
    port, store, ctl, host, send, errors, actions,
    async info() {
      info = null;
      send('info');
      return until(() => info, 3000, 'info');
    },
    async stop() {
      host.dispose();
      ctl.dispose();
      send('stop');
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(2000)]);
      child.kill('SIGKILL');
    },
  };
}

let chromium = null;
try {
  ({ chromium } = await import('playwright'));
} catch {
  chromium = null;
}
const bin = chromium ? findDevHost() : null;
if (!bin) {
  console.log(`  - SKIPPED: ${chromium ? 'rig-remote-dev not built and no cmake' : 'no playwright'}`);
  console.log('\nremote-full: 0/0 passed (skipped)');
  process.exit(0);
}
const mac = await startMac(bin);
const browser = await chromium.launch({ headless: true });
const origin = `http://127.0.0.1:${mac.port}`;
const consoleErrors = [];
const bad = [];
const pairPosts = [];
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
  if (VERBOSE) console.log(`   [page] ${m.type()}: ${m.text()}`);
});
page.on('pageerror', (e) => consoleErrors.push(String(e)));
page.on('response', (r) => {
  if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
});
page.on('request', (r) => {
  if (r.url().endsWith('/api/pair')) pairPosts.push(r.url());
});
const tid = (id) => `[data-testid="${id}"]`;
const text = (id) => page.textContent(tid(id));
const curName = () => mac.store.currentSong().name;

try {
  await T('`/` detects a current browser and goes to /full/ with the code; the page pairs with it, is Control and '
    + 'shows the Mac’s song from the snapshot', async () => {
    const { code } = await mac.info();
    await page.goto(`${origin}/#p=${code}`);
    await page.waitForURL(/\/full\//);
    await until(() => text('rf-tier').then((t) => t === 'Control'), 8000, 'Control');
    assert.equal(new URL(page.url()).hash, '', 'the code left the address bar');
    await until(() => text('rf-song').then((t) => t === curName()), 5000, 'the song');
    assert.equal(await text('rf-conn'), 'Connected');
    const r = await page.evaluate(() => {
      const { store, engine, transport } = window.__remote;
      return { songs: Object.keys(store.get().songs).length, seq: store.seq, inst: engine.listInstruments().length,
        device: transport.device };
    });
    assert.equal(r.songs, Object.keys(mac.store.get().songs).length);
    assert.equal(r.inst, 1, 'the Mac’s instrument list came with the snapshot');
    assert.equal(r.device, 'd1');
    assert.equal(pairPosts.length, 1);
  });

  await T('Control: an edit is refused on the page (nothing sent), Next is a D34 command', async () => {
    const id = mac.store.get().settings.currentSongId;
    const ok = await page.evaluate((id) => window.__remote.store.set(`songs.${id}.name`, 'From the phone'), id);
    assert.equal(ok, false);
    await until(() => text('rf-toast').then((t) => /full access/.test(t)), 2000, 'the toast');
    assert.notEqual(mac.store.getSong(id).name, 'From the phone');
  });

  await T('ask for full access: the check number on the page is the one Settings shows; Allow with it → Full access',
    async () => {
      await page.click(tid('rf-trust'));
      const shown = await until(async () => {
        const t = await text('rf-check');
        const m = /Check number (\d+)/.exec(t || '');
        return m && Number(m[1]);
      }, 4000, 'the check number');
      const info = await mac.info();
      assert.equal(info.pending.check, shown);
      assert.equal(info.pending.device, 'd1');
      mac.send(`allow d1 ${shown}`);
      await until(() => text('rf-tier').then((t) => t === 'Full access'), 4000, 'Full access');
      assert.equal(await page.isVisible(tid('rf-check')), false);
      assert.equal(await page.isVisible(tid('rf-lock-btn')), true, 'trusted: Lock / Unlock');
    });

  await T('Next (trusted) reaches the Mac’s controller; the patch brings the new song back to the page', async () => {
    const before = mac.store.get().settings.currentSongId;
    const seq0 = await page.evaluate(() => window.__remote.store.seq);
    await page.click(tid('rf-next'));
    await until(() => mac.store.get().settings.currentSongId !== before, 5000, 'the Mac switched');
    const name = curName();
    await until(() => text('rf-song').then((t) => t === name), 5000, `the page shows ${name}`);
    const seq1 = await page.evaluate(() => window.__remote.store.seq);
    assert.ok(seq1 > seq0, `patches applied (${seq0} → ${seq1})`);
    // and a trusted edit lands on the Mac
    const id = mac.store.get().settings.currentSongId;
    await page.evaluate((id) => window.__remote.store.set(`songs.${id}.notes`, 'Capo 2'), id);
    await until(() => mac.store.getSong(id).notes === 'Capo 2', 3000, 'the note on the Mac');
  });

  await T('dropped to Control under the Mac’s Lock: Next is refused, PANIC gets through', async () => {
    await page.click(tid('rf-trust')); // Drop full access
    await until(() => text('rf-tier').then((t) => t === 'Control'), 4000, 'Control');
    mac.store.set('settings.performLock', true);
    await until(() => page.isVisible(tid('rf-lock')), 4000, 'Mac locked');
    assert.equal(await page.isDisabled(tid('rf-next')), true, 'only PANIC under Lock');
    const before = mac.store.get().settings.currentSongId;
    const ran = await page.evaluate(() => window.__remote.controller.nextSong());
    assert.equal(ran, false);
    await until(() => text('rf-toast').then((t) => /locked/.test(t)), 2000, 'locked toast');
    assert.equal(mac.store.get().settings.currentSongId, before);
    const n = mac.actions.filter((a) => a === 'panic').length;
    await page.click(tid('rf-panic'));
    await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, 'PANIC on the Mac');
    mac.store.set('settings.performLock', false);
    await until(async () => !(await page.isVisible(tid('rf-lock'))), 3000, 'unlocked');
  });

  await T('round 5 B5-2: after a reload (the same device, a new socket and new ids) PANIC runs on the Mac', async () => {
    const n = mac.actions.filter((a) => a === 'panic').length;
    await page.click(tid('rf-next')); // an id from the first load…
    await page.reload();
    await until(() => text('rf-tier').then((t) => t === 'Control'), 6000, 'back');
    await page.click(tid('rf-panic')); // …and the reloaded page's first ids
    await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, 'PANIC on the Mac');
  });

  await T('/basic/ is the D34 page; `/` with the full page on is the detector', async () => {
    const basic = await (await fetch(`${origin}/basic/`)).text();
    assert.equal(basic, fs.readFileSync(BASIC, 'utf8'));
    const det = await (await fetch(`${origin}/`)).text();
    assert.equal(det, fs.readFileSync(path.join(APP, 'remote/detect.html'), 'utf8'));
    const full = await fetch(`${origin}/full/`);
    assert.match(full.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.match(await full.text(), /\/v\/e2e1\/remote\/full\/boot\.js/); // round 6 S6-1: boot.js loads main.js
  });

  await T('Remove at the Mac: the page says so and never pairs again by itself, not even from the QR link reloaded',
    async () => {
      mac.send('remove d1');
      await until(() => page.isVisible(tid('rf-pair')), 4000, 'the pairing card');
      assert.match(await text('rf-pair-note'), /removed at the Mac/);
      const { code } = await mac.info();
      const posts = pairPosts.length;
      await page.goto(`${origin}/#p=${code}`); // the same QR link again, the pairing window still open
      await page.waitForURL(/\/full\//);
      await until(() => page.isVisible(tid('rf-pair')), 4000, 'the pairing card');
      await sleep(500);
      assert.equal(pairPosts.length, posts, 'no POST /api/pair');
      assert.equal(await page.inputValue(tid('rf-code')), code, 'offered: the code is filled in');
      // a person taps Pair
      await page.click(tid('rf-pair-btn'));
      await until(() => text('rf-tier').then((t) => t === 'Control'), 6000, 'paired again');
    });

  await T('round 6 S6-1: a module that fails to load (the first time) makes the page reload once, then it works',
    async () => {
      const c2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p2 = await c2.newPage();
      let blocked = 0;
      await p2.route('**/remote/full/remote-store.js', (route) => {
        if (blocked++ === 0) return route.abort('connectionreset'); // a socket the Mac closed mid page load
        return route.continue();
      });
      const loads = [];
      p2.on('load', () => loads.push(p2.url()));
      const { code } = await mac.info();
      await p2.goto(`${origin}/full/#p=${code}`);
      await until(() => p2.textContent(tid('rf-tier')).then((t) => t === 'Control'), 8000, 'paired after the reload');
      assert.equal(blocked, 2, 'asked twice: the failed load and the reload');
      assert.ok(loads.length >= 2, `reloaded (${loads.length} loads)`);
      assert.equal(await p2.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.reloaded')), null);
      await c2.close();
    });

  await T('zero console errors, no HTTP ≥ 400; the Mac side saw no refused publish', async () => {
    assert.deepEqual(consoleErrors, []);
    assert.deepEqual(bad, []);
    assert.deepEqual(mac.errors, []);
  });
} finally {
  await browser.close();
  await mac.stop();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nremote-full: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
