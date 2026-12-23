// The fake Mac for the full-remote suites (D49; REMOTE-FULL §6 "Playwright, fake Mac"): the real native server
// (rig-remote-dev --v2 --static app) driven over its stdin / stdout by app/js/remote-host.js, over a real store and
// the real controller with a fake engine, wired as 40-bus.js / remote-mac.js wire it on the Mac. The instrument list is
// the real registry's (app/samples/manifest.json and the synth / organ modules, read from disk), so the remote's
// instrument picker and Edit panels see what a Mac lists. The Revert snapshot is the controller's own "as selected"
// song (what main.js's macBaseline is on a Mac whose Perform took it at the switch); its Revert is revertSong().
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import fs from 'node:fs';
import readline from 'node:readline';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeDoc } from '../../phase1/shell/helpers.mjs';
import { fakePlugin } from '../remote/fake-plugin.mjs';
import { IS_WEBKIT } from '../pw-browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../../..');
export const APP = path.join(ROOT, 'app');
export const BASIC = path.join(APP, 'remote/index.html');
const VERBOSE = !!process.env.VERBOSE;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let testName = '';
/** run.mjs's T: the running test, so each page error says which test logged it. @param {string} name */
export function setTest(name) {
  testName = name;
}

/**
 * Lane REDPL8 (diagnostic; skeptic R1-5): what the pages and the fake Macs saw, per test, so a failed test can say
 * where a message went (CI 47885093956: the Lock overlay's Unlock didn't land on the Mac in 3 s and nothing in the
 * log said why). Recorded, never acted on:
 *   - page: every transport state change with its lastClose, and every ack that isn't ok with its op and path (the
 *     server's own refusals, the Mac's, and the page's offline / timeout), by tapPage;
 *   - mac-in: every message the fake Mac's remote-host received (id, kind, op / fn / cmd, path);
 *   - mac-refused: every ack remote-host answered 'rate-limited', with its lag() then (budgets or the governor).
 */
const DIAG_CAP = 6000;
const diag = [];
let diagFull = 0; // events not kept once the record is full
function note(src, e) {
  if (diag.length >= DIAG_CAP) diagFull += 1;
  else diag.push({ test: testName, at: Date.now(), src, ...e });
}

/**
 * The record for one test, as lines to print when it failed.
 * @param {string} name the test's name
 * @returns {string[]}
 */
export function diagnosticsFor(name) {
  const mine = diag.filter((e) => e.test === name);
  const of = (src) => mine.filter((e) => e.src === src);
  const line = (e) => {
    const { test, src, ...rest } = e;
    return JSON.stringify(rest).slice(0, 300);
  };
  const pages = of('page');
  const macIn = of('mac-in');
  const refused = of('mac-refused');
  const out = [`diagnostics (REDPL8): the pages saw ${pages.filter((e) => e.kind === 'state').length} transport `
    + `state change(s) and ${pages.filter((e) => e.kind === 'ack').length} ack(s) not ok (the server's or the Mac's); `
    + `the fake Mac received ${macIn.length} message(s) and answered ${refused.length} rate-limited`];
  for (const e of pages.slice(-30)) out.push(`  page ${line(e)}`);
  for (const e of refused.slice(-5)) out.push(`  mac refused ${line(e)}`);
  for (const e of macIn.slice(-20)) out.push(`  mac in ${line(e)}`);
  if (diagFull) out.push(`  (record full at ${DIAG_CAP} events: ${diagFull} later ones not kept)`);
  return out;
}

/**
 * Record a page's transport (diagnostics only): its state changes with lastClose, and the acks that aren't ok. The
 * init script catches `__remote` as main.js sets it; `request` is wrapped in place and returns the same promise.
 * @param {import('playwright').Page} page
 * @param {string} tag
 */
export async function tapPage(page, tag) {
  await page.exposeFunction('__rfDiag', (e) => note('page', { page: tag, ...e }));
  await page.addInitScript(() => {
    const send = (e) => {
      try {
        Promise.resolve(globalThis.__rfDiag(e)).catch(() => {});
      } catch {
        /* the test's binding is gone */
      }
    };
    const seen = new WeakSet();
    const hook = (r) => {
      const t = r && r.transport;
      if (!t || seen.has(t)) return;
      seen.add(t);
      t.addEventListener('state', (ev) => send({ kind: 'state', state: t.state, detail: ev.detail,
        lastClose: t.lastClose }));
      const request = t.request;
      t.request = (msg) => {
        const p = request(msg);
        p.then((ack) => {
          if (ack && ack.ok) return;
          const what = msg && (msg.op || msg.fn || msg.cmd || msg.what);
          send({ kind: 'ack', id: ack && ack.id, t: msg && msg.t, what, path: msg && msg.path,
            value: msg && msg.path ? msg.value : undefined, error: ack && ack.error });
        }, () => {});
        return p;
      };
    };
    let value;
    Object.defineProperty(globalThis, '__remote', {
      configurable: true, enumerable: true, get: () => value,
      set: (v) => {
        value = v;
        hook(v);
      },
    });
  });
}

/**
 * Every page of a suite is one address here (127.0.0.1; macOS has no other loopback address), so they share the
 * server's per-address static budget (§4.9: 120/s, burst 400) and its socket cap. In Chromium a context's HTTP cache
 * serves the module graph again, and the warm-up feeds the imports. Playwright's WebKit contexts are ephemeral and,
 * as far as CI shows (inferred, not measured), every load and reload there asks for all ~110 modules, the warm-up's
 * included (CI remote-webkit: 429 on the views' modules and on the reloaded /full/ itself, "timed out waiting for the
 * views"). Real phones each have their own address. On WebKit a navigation waits until the previous one is this long
 * ago: 3.5 s refills the burst.
 */
export const WEBKIT_NAV_GAP_MS = 3500;
let lastNav = 0;
/** Wait (WebKit only) so a page load starts on a refilled static budget. */
export async function paceNav() {
  if (!IS_WEBKIT) return;
  const wait = lastNav + WEBKIT_NAV_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastNav = Date.now();
}
/** Poll `fn` until it answers truthy (its value) or `ms` pass. */
export async function until(fn, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** rig-remote-dev: RIG_REMOTE_DEV, else the first built under native/core/build*, else built once with CMake. */
export function findDevHost() {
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

/** The Mac's instrument list as its engine lists it (the real registry over the files on disk). */
export async function realInstruments() {
  const was = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const text = fs.readFileSync(fileURLToPath(new URL(u)), 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
  };
  try {
    const { InstrumentRegistry } = await import(pathToFileURL(path.join(APP, 'js/engine/instruments.js')).href);
    const r = new InstrumentRegistry({ manifestUrl: pathToFileURL(path.join(APP, 'samples/manifest.json')).href,
      warn: () => {} });
    await r.init();
    return JSON.parse(JSON.stringify(r.list()));
  } finally {
    globalThis.fetch = was;
  }
}

/**
 * A way in to a Mac that drops sockets, as a busy Mac or a Wi-Fi blink does: until the page is loaded a second time,
 * every request for a file whose path ends in `file` has its socket reset (every one: a browser asks once more by itself
 * when a socket it had used before is reset). Nothing is changed in the browser. (Until 2026-12-22 these tests failed
 * the file with page.route and took the route away in its handler: the page reloads at that very moment, and a request
 * that Playwright holds just then is never answered. When that was the page itself, page.evaluate waited for ever and the
 * suite hung without a word.)
 * One socket to the Mac for each of the page's; only the port in what the page sends is the Mac's (as many digits).
 * @param {number} port  the Mac's
 * @param {{file:string}} o
 * @returns {Promise<{port:number, dropped:() => number, close:() => void}>}
 */
export async function startDropper(port, { file }) {
  let dropped = 0;
  let loads = 0;
  const open = new Set();
  const srv = net.createServer((page) => {
    const mac = net.connect(port, '127.0.0.1');
    open.add(page);
    page.on('data', (d) => {
      const t = d.toString('latin1');
      const get = /^(?:GET|POST) (\S+) /.exec(t);
      if (get && get[1].split('?')[0] === '/full/') loads += 1;
      if (get && get[1].split('?')[0].endsWith(file) && loads < 2) {
        dropped += 1;
        page.resetAndDestroy();
        return;
      }
      mac.write(get ? Buffer.from(t.replaceAll(`127.0.0.1:${srv.address().port}`, `127.0.0.1:${port}`), 'latin1') : d);
    });
    mac.on('data', (d) => page.write(d));
    page.on('end', () => mac.end());
    mac.on('end', () => page.end());
    page.on('error', () => {});
    mac.on('error', () => page.destroy());
    page.on('close', () => {
      open.delete(page);
      mac.destroy();
    });
    mac.on('close', () => page.destroy());
  });
  // the same number of digits as the Mac's port, so no length changes
  for (let n = 0; ; n += 1) {
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    if (String(srv.address().port).length === String(port).length) break;
    assert.ok(n < 50, 'no port of the same length');
    await new Promise((r) => srv.close(r));
  }
  return { port: srv.address().port, dropped: () => dropped, close: () => {
    srv.close();
    for (const s of open) s.destroy();
  } };
}

const busState = (locked) => ({
  v: 1, current: { id: 'a', name: 'A', key: 'D' }, modes: [], master: 1, masterDb: 0, droneOn: false, droneKey: 'D',
  audio: 'running', latencyMs: 5, midi: { connected: false, name: null }, lowResource: false, recording: false,
  windowVisible: true, memoryMB: null, locked,
});

const running = new Set();
/** Stop every server started here at once (the watchdog's end of a run). */
export function killMacs() {
  for (const c of running) c.kill('SIGKILL');
}

/**
 * Start the fake Mac.
 * @param {string} bin rig-remote-dev
 * @param {{build?:string, instruments?:object[], baseline?:boolean, port?:number}} [o]  port: a fixed one (a Mac
 *   restarted on the same address, views review S5)
 */
export async function startMac(bin, o = {}) {
  // switch-on review S3: o.v2 === false starts the Mac with Full remote off (the basic page only, no static route)
  const full = o.v2 === false ? [] : ['--v2', '--static', APP, '--build', o.build || 'e2e1'];
  const child = spawn(bin, [...(o.port ? ['--port', String(o.port)] : ['--any-port']), ...full, '--page', BASIC],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  running.add(child);
  child.stdin.on('error', () => {}); // killed by a test (killMacs)
  child.once('exit', () => running.delete(child));
  // switch-on review N8: the Mac's screen lock reaches remote-host as remote-mac.js passes it (screenLocked()) and
  // the server as `screenlock 0|1` (rig_remote_set_screen_locked); host.flush() sends the ctl that says so
  let screenLock = false;
  const send = (line) => {
    child.stdin.write(`${line}\n`);
    if (line.startsWith('screenlock ')) {
      screenLock = line.endsWith('1');
      setTimeout(() => host.flush(), 0);
    }
  };
  const plug = fakePlugin(send); // PHONECARD: not published until a test calls plug.set
  const store = makeStore();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const engine = fakeEngine();
  const list = o.instruments || [{ ref: { type: 'sampler', id: 'piano' }, name: 'Piano', group: 'Piano', params: [] }];
  engine.listInstruments = () => list;
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null });
  await ctl.start();
  const actions = [];
  ctl.addEventListener('action', (e) => actions.push(e.detail && e.detail.type));
  // the Revert snapshot (main.js macBaseline on a Mac whose Perform took it at the switch)
  let base = null;
  const baseSubs = new Set();
  const takeBase = (song) => {
    base = song ? { id: song.id, song: JSON.parse(JSON.stringify(song)) } : null;
    for (const cb of [...baseSubs]) cb();
  };
  takeBase(store.currentSong());
  ctl.addEventListener('songSelected', (e) => takeBase(e.detail && e.detail.songSnapshot));
  const baseline = o.baseline === false ? undefined : {
    get: () => base,
    onChange(cb) {
      baseSubs.add(cb);
      return () => baseSubs.delete(cb);
    },
    revert: () => ctl.revertSong(),
  };
  const host = createRemoteHost({
    store, controller: ctl, engine, baseline,
    publish: (json) => send(`v2pub ${json}`),
    reply: (device, json) => {
      if (json.includes('"rate-limited"')) note('mac-refused', { device, ack: json.slice(0, 160), lag: host.lag() });
      send(`v2reply ${device} ${json}`);
    },
    tierOf: () => 'trusted', // the server's stamp at hand-out decides (busv2-e2e does the same)
    screenLocked: () => screenLock,
  });
  let info = null;
  const errors = [];
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (VERBOSE) console.log(`   [mac] ${line.slice(0, 300)}`);
    if (line.startsWith('ready ')) resolveReady(Number(line.slice(6)));
    else if (line.startsWith('info ')) info = JSON.parse(line.slice(5));
    else if (line.startsWith('plugin ')) plug.take(line.slice(7)); // PHONECARD: a phone and a plugin's card
    else if (line.startsWith('error ')) errors.push(line);
    else if (line.startsWith('v2 ')) {
      const { from, msg } = JSON.parse(line.slice(3));
      if (msg && msg.t !== 'sub' && msg.t !== 'hello') { // REDPL8 diagnostics: what reached the Mac's host
        const what = msg.op || msg.fn || msg.cmd || msg.what;
        note('mac-in', { device: from && from.device, id: msg.id, t: msg.t, what, path: msg.path,
          value: msg.path ? msg.value : undefined });
      }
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
  // 48b173b / re-review R2-N8: the server refuses a second Allow within decisionGapMs (1 s, busv2-review S2) of the
  // last one, so every Allow the tests make at the Mac goes through allow(), which waits that out
  let lastAllowAt = -Infinity;
  async function allow(device, check, scope = '') {
    const gap = 1100 - (Date.now() - lastAllowAt);
    if (gap > 0) await sleep(gap);
    send(`allow ${device} ${check}${scope ? ` ${scope}` : ''}`);
    lastAllowAt = Date.now();
  }
  return {
    port, store, ctl, host, send, allow, errors, actions, engine, plug,
    get baseline() {
      return base;
    },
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

/**
 * Collect a page's console errors and HTTP ≥ 400 responses (CLAUDE.md: zero of either).
 * @param {import('playwright').Page} page
 * @param {string} tag
 */
export function watchPage(page, tag) {
  const errors = [];
  const bad = [];
  const w = { errors, bad, allow: null }; // allow: a RegExp of console errors a test expects (it sets and clears it)
  page.on('console', (m) => {
    const allowed = w.allow && w.allow.test(m.text());
    if (m.type() === 'error' && !allowed) errors.push(`${tag} [${testName}]: ${m.text()}`);
    if (VERBOSE) console.log(`   [${tag}] ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`${tag} [${testName}]: ${e && e.stack ? e.stack : e}`));
  page.on('response', (r) => {
    if (r.status() >= 400) bad.push(`${tag} [${testName}]: ${r.status()} ${r.url()}`);
  });
  return w;
}

/**
 * Pair a fresh page (the QR link) and, with `trusted`, ask for full access and Allow it with the check number.
 * @returns {Promise<string>} the device id
 */
export async function pairPage(page, mac, origin, { trusted = false } = {}) {
  const { code } = await mac.info();
  await paceNav();
  await page.goto(`${origin}/#p=${code}`);
  await page.waitForURL(/\/full\//);
  await until(() => page.evaluate(() => window.__remote?.transport?.state === 'live'), 8000, 'live');
  const device = await page.evaluate(() => window.__remote.transport.device);
  if (!trusted) return device;
  await page.evaluate(() => window.__remote.transport.send({ t: 'trust', want: true }));
  const check = await until(async () => {
    const i = await mac.info();
    return i.pending && i.pending.device === device ? i.pending.check : null;
  }, 4000, 'the request');
  await mac.allow(device, check); // waits out the server's 1 s between Allows (step 10's three phones in a row)
  await until(() => page.evaluate(() => window.__remote.transport.tier === 'trusted'), 4000, 'Full access');
  return device;
}
