// Shared helpers for the integration suites (test/integration/*.mjs). Not a test file.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../..');
export const logsDir = path.join(repoRoot, 'test', 'logs');

/** A TCP port that is free on 127.0.0.1 right now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** true when nothing listens on 127.0.0.1:port. */
export function portIsFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** GET http://127.0.0.1:port/path → {status, headers, body} or null on connection error. */
export function httpGet(port, p = '/', { timeout = 2000, headers = {} } = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(null));
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 10000, interval = 100, what = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out after ${timeout} ms waiting for ${what}`);
    await sleep(interval);
  }
}

export const hasXvfb = () => process.platform === 'linux' && spawnSync('which', ['xvfb-run']).status === 0;

/**
 * Environment for launching Electron from a test: the caller's env plus `extra`, minus ELECTRON_RUN_AS_NODE.
 * L-1: a shell started from an Electron host (VS Code's terminal, the Claude desktop app) inherits
 * ELECTRON_RUN_AS_NODE=1, and then `npx electron .` runs main.js as plain Node: require('electron').app is
 * undefined and main.js dies at its first app.setPath() before any self-test report.
 * @param {Record<string, string>} [extra]
 * @returns {Record<string, string>}
 */
export function electronEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/**
 * Browser permissions the Playwright suites grant for Web MIDI (L-4). Only 'midi': Chromium then rejects
 * requestMIDIAccess at once (NotAllowedError → status.midi.reason 'denied') and the suites drive MIDI through
 * `midi._inject`. Granting 'midi-sysex' lets the request reach the host's real MIDI stack (CoreMIDI on a Mac with
 * keyboards attached), where it can stay pending (L-3). Grant sysex only in a test that needs real ports, and say why.
 */
export const MIDI_PERMISSIONS = Object.freeze(['midi']);

/**
 * themes-setup: pin a theme for a whole Playwright context before any page script runs. Suites that assert the
 * base (Classic) look call `await pinTheme(context, 'classic')`; the app's default is Sanctuary since themes-setup.
 * Writes the boot mirror and settings.theme in the stored library (a fresh one when none exists yet; the store
 * migrates it and seeds the factory songs as usual), so boot.js and main.js agree and nothing switches at runtime.
 * @param {import('playwright').BrowserContext} context
 * @param {string} id a registered theme id (app/js/shared/themes.js)
 */
export async function pinTheme(context, id) {
  await context.addInitScript((tid) => {
    try {
      localStorage.setItem('worship-rig.theme', tid);
      const raw = localStorage.getItem('rig.v1');
      const lib = raw ? JSON.parse(raw) : { schema: 1, songs: {}, setlists: {}, settings: {}, meta: {} };
      if (!lib.settings || lib.settings.theme !== tid) {
        lib.settings = { ...(lib.settings || {}), theme: tid };
        localStorage.setItem('rig.v1', JSON.stringify(lib));
      }
    } catch {
      /* storage blocked: the default theme applies */
    }
  }, id);
}

/**
 * L-4: wait for `window.__rig.ready` (controller.start(): audio + song up; MIDI is not awaited since l3) with a
 * bound. Rejects after `timeout` ms with controller.status.midi / audio / ready in the message, so a hang names its
 * cause instead of burning the suite's whole budget. Waits for `window.__rig` itself within the same bound.
 * @param {import('playwright').Page} page
 * @param {{timeout?: number, what?: string}} [o]
 * @returns {Promise<void>}
 */
export async function waitRigReady(page, { timeout = 30000, what = 'window.__rig.ready' } = {}) {
  const t0 = Date.now();
  await page.waitForFunction(() => !!(window.__rig && window.__rig.ready), null, { timeout, polling: 50 });
  const left = Math.max(1000, timeout - (Date.now() - t0));
  const probe = page.evaluate(async (ms) => {
    const c = window.__rig.controller;
    const ok = await Promise.race([
      Promise.resolve(window.__rig.ready).then(() => true, () => true),
      new Promise((res) => setTimeout(() => res(false), ms)),
    ]);
    const st = (c && c.status) || {};
    return { ok, midi: st.midi || null, audio: st.audio ?? null, ready: st.ready ?? null, songId: st.songId ?? null };
  }, left);
  // Node-side guard too: a page.evaluate on a hung renderer has no timeout of its own.
  let timer = null;
  const guard = new Promise((res) => {
    timer = setTimeout(() => res({ ok: false, midi: '(renderer did not answer)', audio: null, ready: null }), left + 5000);
  });
  const r = await Promise.race([probe, guard]).finally(() => clearTimeout(timer));
  if (!r.ok) {
    const midi = r.midi && typeof r.midi === 'object' ? { ...r.midi, inputs: (r.midi.inputs || []).length } : r.midi;
    throw new Error(`${what} did not resolve within ${timeout} ms; controller.status.midi=${JSON.stringify(midi)} ` +
      `audio=${r.audio} ready=${r.ready} songId=${r.songId}`);
  }
}

/**
 * E2 (flag-off purity race): wait until the controller's MIDI init has an answer (`controller.midiReady()`, L-3), so
 * Settings' MIDI-clock select (`populateClock`, filled on midi 'devices') and the MIDI input list hold the ports.
 * `waitRigReady` does not await MIDI, and under load `requestMIDIAccess` can answer seconds later, so a snapshot taken
 * after a fixed wait had the "Midi Through" option on one side only. Resolves true when MIDI settled (granted or
 * unavailable), false when the bound ran out (an unanswered prompt; a granted Playwright context always answers).
 * @param {import('playwright').Page} page
 * @param {number} [timeout]
 * @returns {Promise<boolean>}
 */
export async function waitMidiSettled(page, timeout = 20000) {
  return page.evaluate(async (ms) => {
    const c = window.__rig && window.__rig.controller;
    if (!c || typeof c.midiReady !== 'function') return true; // a build without L-3: nothing to wait on
    const ok = await Promise.race([
      Promise.resolve(c.midiReady()).then(() => true, () => true),
      new Promise((res) => setTimeout(() => res(false), ms)),
    ]);
    // the 'devices' listeners run synchronously in init's _reattach; one frame for anything they schedule
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    return ok;
  }, timeout);
}

/**
 * E2 (chart contrast flake): wait until no CSS transition is running (buttons fade their colours over 80 ms,
 * styles.css `.btn`). Transitions advance on rendered frames, so under load a fixed wait could read a colour still
 * on its way from the old theme over the new background (seen: 1.34 : 1, 1.56 : 1). Bounded; resolves the count of
 * transitions that were still running when the bound ran out (0 = settled).
 * @param {import('playwright').Page} page
 * @param {number} [timeout]
 * @returns {Promise<number>}
 */
export async function settleTransitions(page, timeout = 5000) {
  return page.evaluate(async (ms) => {
    const frame = () => new Promise((res) => requestAnimationFrame(() => res()));
    await frame();
    await frame();
    const end = Date.now() + ms;
    const running = () => document.getAnimations().filter((a) => a.constructor.name === 'CSSTransition'
      && a.playState !== 'finished' && a.playState !== 'idle');
    while (running().length && Date.now() < end) {
      await Promise.race([Promise.all(running().map((a) => a.finished.catch(() => null))),
        new Promise((res) => setTimeout(res, Math.max(0, end - Date.now())))]);
    }
    return running().length;
  }, timeout);
}

/**
 * Browser-side (pass it to page.evaluate): take every toast off the page through the app, then empty `#toasts`.
 * U7CFIX: emptying `#toasts` alone left main.js's `liveToasts` holding the entries it had removed. The app kept
 * counting them as on screen (warnings live 7 s), so with two of them its trim to two (round4-perform P8: the lowest
 * rank goes first) dropped each later ok / info toast the moment it was added, and a repeat of a removed toast's words
 * only bumped the ×N of an element no longer on the page. `__rig.ui.toast(text)` on words still showing returns that
 * toast's handle (an identical message is merged), and its `dismiss()` takes it out of `liveToasts` too.
 * It reaches only toasts still in the DOM: a DOM-only clear that ran earlier in the same page leaves ghosts in
 * `liveToasts` that this can't see (U7CFIX skeptic R1-4).
 * @returns {void}
 */
export function clearToastsInPage() {
  const box = document.getElementById('toasts');
  if (!box) return;
  const toast = globalThis.__rig?.ui?.toast;
  if (typeof toast === 'function') {
    // .leaving ones are out of liveToasts already: toasting their words again would put up a new toast
    for (const m of box.querySelectorAll('.toast:not(.leaving) > .toast-msg')) toast(m.textContent)?.dismiss();
  }
  box.replaceChildren(); // the .leaving ones too, without their 220 ms fade
}

/**
 * E2 (chart contrast flake): show theme `id` the way the app does, through `settings.theme` (a later store write
 * re-applies the stored theme, so `__rig.theme.apply` alone could be undone between the switch and a read), wait
 * for the switch to land (`__rig.theme.pending`, `current === id`) and for the colour transitions to end.
 * @param {import('playwright').Page} page
 * @param {string} id a pickable theme id
 * @returns {Promise<void>}
 */
export async function showTheme(page, id) {
  const shown = await page.evaluate(async (tid) => {
    const { store, theme } = window.__rig;
    store.set('settings.theme', tid);
    const end = Date.now() + 15000;
    for (;;) {
      // main.js sets `current` when a switch starts and `pending` resolves when it shows: let the store's
      // subscriber run, then wait for the switch it started
      await new Promise((res) => setTimeout(res, 0));
      await theme.pending;
      if (theme.current === tid || Date.now() > end) return theme.current;
      await new Promise((res) => setTimeout(res, 50));
    }
  }, id);
  if (shown !== id) throw new Error(`theme ${id} did not land (showing ${shown})`);
  const left = await settleTransitions(page);
  if (left) throw new Error(`theme ${id}: ${left} CSS transition(s) still running after 5 s`);
}

/**
 * Real app/ exposed through a throw-away directory: every entry of app/ is a symlink to the real one, only
 * index.html is a copy with one extra `<script type="module" src="./__it/probe.js">` after the app's own
 * bootstrap. The CSP (script-src 'self') allows it because the probe is served from the same origin.
 */
export function buildAppWrapper(probeSource, { prefix = 'rig-it-' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const app = path.join(tmp, 'app');
  fs.mkdirSync(app);
  const src = path.join(repoRoot, 'app');
  for (const f of fs.readdirSync(src)) {
    if (f === 'index.html') continue;
    fs.symlinkSync(path.join(src, f), path.join(app, f));
  }
  const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
  const tag = '<script type="module" src="./__it/probe.js"></script>\n';
  if (!html.includes('</body>')) throw new Error('app/index.html has no </body>; cannot inject the probe');
  fs.writeFileSync(path.join(app, 'index.html'), html.replace('</body>', `${tag}</body>`));
  fs.mkdirSync(path.join(app, '__it'));
  fs.writeFileSync(path.join(app, '__it', 'probe.js'), probeSource);
  const dirs = { userData: path.join(tmp, 'userData'), recordings: path.join(tmp, 'recordings'), pads: path.join(tmp, 'pads') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  return { tmp, app, ...dirs, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

/** Parse + sanity-check a 16-bit PCM WAV buffer. Returns {channels, sampleRate, bits, dataBytes, seconds, peak, rmsDb, ok, problems[]}. */
export function inspectWav(buf) {
  const problems = [];
  const str = (o, n) => buf.toString('ascii', o, o + n);
  if (buf.length < 44) return { ok: false, problems: [`only ${buf.length} bytes`] };
  if (str(0, 4) !== 'RIFF') problems.push('no RIFF');
  if (str(8, 4) !== 'WAVE') problems.push('no WAVE');
  if (buf.readUInt32LE(4) !== buf.length - 8) problems.push(`RIFF size ${buf.readUInt32LE(4)} ≠ file−8 ${buf.length - 8}`);
  // walk chunks
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = str(off, 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10), sampleRate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') {
      data = { off: off + 8, size };
      break;
    }
    off += 8 + size + (size & 1);
  }
  if (!fmt) return { ok: false, problems: [...problems, 'no fmt chunk'] };
  if (!data) return { ok: false, problems: [...problems, 'no data chunk'] };
  if (fmt.format !== 1) problems.push(`format ${fmt.format} ≠ PCM`);
  if (fmt.bits !== 16) problems.push(`${fmt.bits}-bit`);
  if (data.off + data.size !== buf.length) problems.push(`data size ${data.size} ≠ remaining ${buf.length - data.off}`);
  const n = Math.floor(Math.min(data.size, buf.length - data.off) / 2);
  const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset + data.off, buf.byteOffset + data.off + n * 2));
  let peak = 0;
  let ss = 0;
  for (const v of pcm) {
    const a = Math.abs(v);
    if (a > peak) peak = a;
    ss += v * v;
  }
  const rmsDb = 20 * Math.log10(Math.sqrt(ss / Math.max(1, n)) / 32768 + 1e-12);
  const seconds = data.size / (fmt.channels * 2) / fmt.sampleRate;
  return { ...fmt, dataBytes: data.size, seconds, peak, rmsDb, ok: problems.length === 0, problems };
}

/** node:test-free mini harness: check(name, ok, info) + summary + exit code. */
export function checker(label) {
  const results = [];
  const check = (name, ok, info = '') => {
    results.push({ name, ok: !!ok, info });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`);
    return !!ok;
  };
  const skip = (name, why) => {
    results.push({ name, ok: true, skipped: true, info: why });
    console.log(`SKIP  ${name}  — ${why}`);
  };
  const finish = () => {
    const failed = results.filter((r) => !r.ok);
    const skipped = results.filter((r) => r.skipped).length;
    console.log(`\n${label}: ${results.length - failed.length - skipped}/${results.length - skipped} passed${skipped ? `, ${skipped} skipped` : ''}, ${failed.length} failed`);
    for (const f of failed) console.log(`  FAILED: ${f.name}`);
    return failed.length ? 1 : 0;
  };
  return { check, skip, finish, results };
}

/** In-page helpers (stringified into page.evaluate / the Electron probe): peak-of-channels RMS from the engine analysers + NaN flag. */
export const PAGE_METER_SRC = `
  function __itMeter(engine) {
    let worst = -Infinity, nan = false;
    for (const an of [engine.analyserL, engine.analyserR]) {
      if (!an) continue;
      const buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) { const v = buf[i]; if (!Number.isFinite(v)) nan = true; else s += v * v; }
      const db = 10 * Math.log10(s / buf.length + 1e-20);
      if (db > worst) worst = db;
    }
    return { db: worst, nan };
  }`;
