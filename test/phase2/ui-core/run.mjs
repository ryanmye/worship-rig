#!/usr/bin/env node
// ui-core Phase 2 test: loads the real app (server.js, app/) in full Chromium (new headless) and drives the core of
// the v6 Perform: boot and the audio overlay, every factory song's sound from the setlist (cue + GO), Prev / GO, a
// strip fader → engine + store + localStorage, the drone key grid → engine.drone.key, transpose, PANIC with held and
// pedalled voices, REC (OPFS sink), zero console errors, and the first-run autoplay overlay. Also run against the
// native core by test/unit/engine-bridge/ui-core-devhost.mjs (the bridge-aware HELPERS below).
// D64 (2.0.2): the classic Perform is gone; this file was its suite (about 90 tests on the classic screens). The
// behaviour checks above moved to the v6 Perform; the classic layout, lock table, banners, meters, responsive and
// contrast checks went with the classic Perform (the v6 ones are in ui-v6 / ui-v6-ipad / ui-v6-edit).
// `node test/phase2/ui-core/run.mjs` exits 0 on success. Screenshots → test/phase2/ui-core/screenshots/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { pinTheme } from '../../integration/lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const appDir = path.join(repo, 'app');
const shots = path.join(here, 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
const { createServer } = require('../../../server.js');

// The Edit and Settings views' files; while one is absent the page's own 404 for it is expected, nothing else is.
// (hv2-edit-integrate: the H-v2 Edit replaced views/edit.js.)
const SIBLING_FILES = [
  'styles-settings.css', 'js/views/edit/styles-edit-v2.css', 'js/views/edit/core.js', 'js/views/settings.js',
];
const missingSiblings = SIBLING_FILES.filter((f) => !fs.existsSync(path.join(appDir, f)));

let server;
let base;
let browser;
let context;
let page;
const consoleErrors = [];

function watchConsole(p, sink) {
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url || '';
    if (/status of 404/.test(m.text()) && missingSiblings.some((f) => url.endsWith(`/${f}`))) return;
    sink.push(`${m.text()} @ ${url}`);
  });
  p.on('pageerror', (e) => sink.push(`pageerror: ${e.message}`));
}

/**
 * In-page helpers (RMS via engine analysers, waits).
 * UIC (UIB review O1): the suite also runs against the 2.0 BridgeEngine (ui-core-devhost.mjs: the real UI on the
 * native core). There the Web Audio internals the suite reads (`engine.slots`, AudioNode taps, `pedaled`, `sounding`)
 * do not exist, so each helper below reads the CONTRACTED member instead when `engine.ctx` is not a
 * BaseAudioContext (native/contract/engine-api.json `methods`): `getSlotPlayRange(i)` for "slot i is built",
 * `slotLevel(i)` for a strip's level, `_debugStats()` (the core's 1 s stats: voices, sounding, pedaled) and the
 * `notes` event for the held notes. Every web-engine branch is the suite's original read, unchanged.
 */
const HELPERS = () => {
  const isBridge = () => {
    const c = window.__rig.engine.ctx;
    return !(typeof BaseAudioContext === 'function' && c instanceof BaseAudioContext);
  };
  // bridge: the analyser facade writes the latest tick peak at index 0 (contract 6.6), so the level is that peak in
  // dBFS (an RMS over the 2048-sample buffer would read it 33 dB low)
  const rmsNow = () => {
    const e = window.__rig.engine;
    const bridge = isBridge();
    let worst = -Infinity;
    for (const an of [e.analyserL, e.analyserR]) {
      if (!an) continue;
      const buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(buf);
      let db;
      if (bridge) {
        let pk = 0;
        for (let i = 0; i < buf.length; i++) pk = Math.max(pk, Math.abs(buf[i]));
        db = 20 * Math.log10(pk + 1e-10);
      } else {
        let s = 0;
        for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
        db = 10 * Math.log10(s / buf.length + 1e-20);
      }
      if (db > worst) worst = db;
    }
    return worst;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // bridge: the held notes as the core reports them (`notes` events); the web engine's own Set otherwise
  let held = new Set();
  window.__rig.engine.addEventListener('notes', (ev) => {
    held = new Set((ev.detail && ev.detail.held) || []);
  });
  const stats = () => (typeof window.__rig.engine._debugStats === 'function' ? window.__rig.engine._debugStats() : {});
  window.__t = {
    isBridge,
    rmsNow,
    sleep,
    /** max RMS (dBFS) seen over `ms` */
    async maxRms(ms) {
      let m = -Infinity;
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        m = Math.max(m, rmsNow());
        await sleep(20);
      }
      return m;
    },
    /** average-ish level: median of RMS samples over `ms` */
    async level(ms = 200) {
      const xs = [];
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        xs.push(rmsNow());
        await sleep(20);
      }
      xs.sort((a, b) => a - b);
      return xs[Math.floor(xs.length / 2)];
    },
    /** first time (ms) the level stays ≤ target for 150 ms, or null after `timeout` */
    async until(target, timeout) {
      const t0 = performance.now();
      let okSince = null;
      while (performance.now() - t0 < timeout) {
        const l = rmsNow();
        if (l <= target) {
          okSince ??= performance.now();
          if (performance.now() - okSince >= 150) return performance.now() - t0;
        } else okSince = null;
        await sleep(20);
      }
      return null;
    },
    slotVoices() {
      const e = window.__rig.engine;
      if (isBridge()) return Number(stats().voices) || 0; // the core's live voice total
      let v = 0;
      for (const sc of [...e.slots, ...e.retiring]) if (sc) v += sc.inst.liveVoiceCount?.() || 0;
      return v;
    },
    /** notes held down on the pedal (web: engine.pedaled; bridge: the core's stats.pedaled) */
    pedaled() {
      return isBridge() ? Number(stats().pedaled) || 0 : window.__rig.engine.pedaled.size;
    },
    /** notes still sounding (web: engine.sounding; bridge: the core's stats.sounding) */
    sounding() {
      return isBridge() ? Number(stats().sounding) || 0 : window.__rig.engine.sounding.size;
    },
    /**
     * A param's value in the engine (web: engine.getParam, a test hook). The bridge engine answers it from its mirror
     * of the core's `get {what:'param'}` (CORE2B, contract minor 5); an engine without getParam gives undefined (the
     * test then fails on the value, with no page error).
     */
    param(path) {
      const e = window.__rig.engine;
      return isBridge() && typeof e.getParam !== 'function' ? undefined : e.getParam(path);
    },
    /**
     * The engine's transpose (web: engine.transpose). The bridge engine has no `transpose` member; its contracted
     * getSlotPlayRange(i).transpose is the engine transpose + 12 × the slot's octave + the slot's own transpose, so the
     * engine's part is read off the first filled slot (the shim's applied value: it proves the call reached the
     * engine, as engine.transpose does on the web engine).
     */
    transposeNow() {
      const e = window.__rig.engine;
      if (!isBridge() || typeof e.transpose === 'number') return e.transpose;
      const song = window.__rig.store.currentSong();
      for (let i = 0; i < 16; i++) {
        const r = e.getSlotPlayRange(i);
        const sl = song && song.patch.slots[i];
        if (r && sl) return r.transpose - 12 * (Number(sl.octave) || 0) - (Number(sl.transpose) || 0);
      }
      return undefined;
    },
    /** clicks the metronome scheduled (web: engine.metronome.stats.ticks; bridge: the core's stats.click.ticks) */
    clickTicks() {
      const e = window.__rig.engine;
      return isBridge() && !e.metronome ? Number(stats().click?.ticks) || 0 : e.metronome.stats.ticks;
    },
    /** is the metronome running (web: engine.metronome.running; bridge: the contracted clickState().running) */
    clickRunning() {
      const e = window.__rig.engine;
      return isBridge() && !e.metronome ? !!e.clickState()?.running : e.metronome.running;
    },
    /** slot meter taps (web: engine.slotTapCount(); bridge: the core's stats.slotLevelTaps) */
    slotTaps() {
      return isBridge() ? Number(stats().slotLevelTaps) || 0 : window.__rig.engine.slotTapCount();
    },
    /** the drone's mode in the engine (web: drone.getState(); bridge: the contracted drone.cfg) */
    droneMode() {
      const d = window.__rig.engine.drone;
      return isBridge() && typeof d.getState !== 'function' ? d.cfg.mode : d.getState().mode;
    },
    /** is `n` held (web: engine.activeNotes; bridge: the core's last `notes` event) */
    holds(n) {
      return isBridge() ? held.has(n) : window.__rig.engine.activeNotes.has(n);
    },
    /** is `n` sounding (web: engine.sounding, held or ringing; bridge: held in the core's last `notes` event) */
    soundingHas(n) {
      return isBridge() ? held.has(n) : window.__rig.engine.sounding.has(n);
    },
    /**
     * Bridge: resolve once the core's 1 s stats have refreshed `n` times (a stats read after an action then describes a
     * moment after it, not up to 1 s before); the web engine's reads are live, so nothing to wait for.
     */
    async freshStats(n = 1, timeout = 4000) {
      if (!isBridge()) return true;
      const t0 = performance.now();
      let seen = 0;
      let last = stats().frames;
      while (performance.now() - t0 < timeout) {
        await sleep(25);
        const f = stats().frames;
        if (f !== last) {
          last = f;
          if (++seen >= n) return true;
        }
      }
      return false;
    },
  };
};

/**
 * UIC: rig-devhost serves one page at a time (the newest wins: native/devhost/README.md), so a test that boots the app
 * in a second page leaves this suite's page without its engine for every later test (the rig-devhost run lost
 * v11-polish / v11-metronome / v11-decisions that way). Against the bridge engine, reload the page so it is the
 * newest again and re-install the in-page helpers; against the web engine (server.js serves any number of pages)
 * nothing happens.
 */
/** Toasts are click-through overlays; clear them so screenshots show the controls underneath. */
async function clearToasts() {
  await page.evaluate(() => document.querySelectorAll('#toasts .toast').forEach((t) => t.remove()));
}

async function waitSong(id) {
  await page.waitForFunction(
    (sid) => {
      const r = window.__rig;
      const s = r.controller.status;
      if (s.loading || s.songId !== sid || r.store.get().settings.currentSongId !== sid) return false;
      const e = r.engine;
      // UIC: the bridge engine has no `slots` (a Web Audio internal); getSlotPlayRange(i) is non-null for a slot of the
      // committed song (contracted), i.e. the same "a slot is built" question
      if (!Array.isArray(e.slots)) return Array.from({ length: 16 }, (_, i) => e.getSlotPlayRange(i)).some(Boolean);
      return e.slots.some(Boolean);
    },
    id,
    { timeout: 30000 },
  );
}

/**
 * E3 stress knobs (bridge only; unset = off). They deliver some of the core's events late, in order, which is what a
 * loaded box does to the page's read-after-action races, so a test that reads such state without waiting for it fails
 * here every time:
 *   RIG_TEST_EVENT_DELAY_MS    `click` events and the `notes` events that release every key (Panic, noteOff)
 *   RIG_TEST_NOTE_ON_DELAY_MS  the `notes` events that report a held key
 */
const EVENT_DELAY_MS = Number(process.env.RIG_TEST_EVENT_DELAY_MS) || 0;
const NOTE_ON_DELAY_MS = Number(process.env.RIG_TEST_NOTE_ON_DELAY_MS) || 0;
const DELAY_IN_PAGE = ([ms, onMs]) => {
  const e = window.__rig.engine;
  if (!(ms || onMs) || typeof e._onEvent !== 'function') return 'off';
  if (e.__eventDelay) return 'on';
  e.__eventDelay = true;
  const orig = e._onEvent.bind(e);
  const delayOf = (m) => {
    if (!m) return 0;
    if (m.ev === 'click') return ms;
    if (m.ev === 'notes') return m.held && m.held.length ? onMs : ms;
    return 0;
  };
  // later events queue behind a delayed one, so the order the core sent them in is kept
  let last = 0;
  e._onEvent = (m) => {
    const d = delayOf(m);
    if (!d && last <= performance.now()) return orig(m);
    last = Math.max(last, performance.now() + d);
    setTimeout(() => orig(m), last - performance.now());
    return undefined;
  };
  return 'on';
};
/** E3 skeptic: says whether the knobs took, so a run that sets them never passes on knobs that did nothing. */
async function installEventDelay() {
  if (!(EVENT_DELAY_MS || NOTE_ON_DELAY_MS)) return;
  const r = await page.evaluate(DELAY_IN_PAGE, [EVENT_DELAY_MS, NOTE_ON_DELAY_MS]);
  const how = r === 'on' ? 'on' : 'off: not the bridge engine';
  console.log(`# E3 event delay knobs (${EVENT_DELAY_MS} / ${NOTE_ON_DELAY_MS} ms): ${how}`);
}

/** The v6 sidebar on its Setlist module (DESIGN-P UI-11: its tab; the song bar's Setlist button is gone). */
async function showSetlist() {
  if (await page.isVisible('[data-testid="v6-setlist-mod"]')) return;
  await page.evaluate(() => window.__rig.views.v6.sidebar.open('setlist'));
  await page.waitForSelector('[data-testid="v6-setlist-mod"]', { state: 'visible', timeout: 10000 });
}

/**
 * Lane S (DECISIONS D6): a setlist row cues its song and GO plays it. "Go to song i from the setlist" is therefore a
 * tap on the row, then GO when that left a cue (the row of the playing song cues nothing).
 */
async function pickChip(i) {
  await showSetlist();
  await page.click(`[data-testid="v6-sl-${i}"]`);
  if (await page.evaluate(() => !!window.__rig.controller.status.cue)) await page.click('[data-testid="v6-go"]');
}

async function currentSong() {
  return page.evaluate(() => {
    const s = window.__rig.store.currentSong();
    return { id: s.id, name: s.name, hearIn: s.hearIn, playIn: s.playIn, index: window.__rig.store.currentIndex() };
  });
}

/** In-page hold (synthetic pointer events) for tests that run inside page.evaluate. */
const HOLD_IN_PAGE = () => {
  window.__holdEl = async (el, ms = 720) => {
    const o = { bubbles: true, pointerId: 7, button: 0, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', o));
    await new Promise((res) => setTimeout(res, ms));
    el.dispatchEvent(new PointerEvent('pointerup', o));
  };
};

/**
 * noteOn(60) → sound within 500 ms, noteOff → silence (release allowed).
 * Main output (engine.analyserL/R) must exceed −50 dBFS. Because a drone and reverb tails also live on the main
 * output, the note itself is judged on taps of the current slots' channel strips (post fader + wheel, pre FX):
 * they must carry > −50 dBFS within 500 ms and fall below −70 dBFS within 8 s of noteOff.
 */
async function assertSoundAndRelease(label) {
  const r = await page.evaluate(async () => {
    const t = window.__t;
    const e = window.__rig.engine;
    const c = window.__rig.controller;
    // UIC: against the bridge engine the strips are the core's; the contracted engine.slotLevel(i) reports each
    // filled slot's level (the core's per-slot meter, post fader, pre FX, like the web taps below)
    const bridge = t.isBridge();
    const live = bridge ? Array.from({ length: 16 }, (_, i) => i).filter((i) => e.getSlotPlayRange(i)) : [];
    const taps = bridge ? [] : e.slots.filter(Boolean).map((sc) => {
      const an = new AnalyserNode(e.ctx, { fftSize: 2048 });
      sc.strip.pan.connect(an);
      return { an, sc };
    });
    const tapRms = () => {
      let worst = -Infinity;
      if (bridge) {
        for (const i of live) worst = Math.max(worst, 20 * Math.log10((e.slotLevel(i)?.rms || 0) + 1e-10));
        return worst;
      }
      const buf = new Float32Array(2048);
      for (const { an } of taps) {
        an.getFloatTimeDomainData(buf);
        let s2 = 0;
        for (let i = 0; i < buf.length; i++) s2 += buf[i] * buf[i];
        worst = Math.max(worst, 10 * Math.log10(s2 / buf.length + 1e-20));
      }
      return worst;
    };
    if (bridge) {
      tapRms(); // subscribes the slot meters (contract 6.6: a meter is streamed once read)
      await t.sleep(150);
    }
    const tapBefore = tapRms();
    c.perform.noteOn(60, 100);
    let mainPeak = -Infinity;
    let tapPeak = -Infinity;
    const t0 = performance.now();
    while (performance.now() - t0 < 500) {
      mainPeak = Math.max(mainPeak, t.rmsNow());
      tapPeak = Math.max(tapPeak, tapRms());
      await t.sleep(20);
    }
    c.perform.noteOff(60);
    const t1 = performance.now();
    let tookMs = null;
    let quietSince = null;
    while (performance.now() - t1 < 8000) {
      if (tapRms() < -70) {
        quietSince ??= performance.now();
        if (performance.now() - quietSince > 150) {
          tookMs = quietSince - t1;
          break;
        }
      } else quietSince = null;
      await t.sleep(25);
    }
    for (const { an, sc } of taps) {
      try {
        sc.strip.pan.disconnect(an);
      } catch {
        /* retired */
      }
    }
    if (bridge) await t.freshStats(); // the core's stats come once a second
    return { mainPeak, tapPeak, tapBefore, tookMs, sounding: t.sounding() };
  });
  assert.ok(r.mainPeak > -50, `${label}: output peak ${r.mainPeak.toFixed(1)} dBFS should exceed −50 dBFS`);
  assert.ok(r.tapPeak > -50, `${label}: the note reaches ${r.tapPeak.toFixed(1)} dBFS on the slot strips within 500 ms (expected > −50)`);
  assert.ok(r.tapBefore < -70, `${label}: slots silent before the note (${r.tapBefore.toFixed(1)})`);
  assert.notEqual(r.tookMs, null, `${label}: slot output did not fall below −70 dBFS within 8 s after noteOff`);
  assert.equal(r.sounding, 0, `${label}: sounding map should be empty after noteOff`);
  return r;
}

before(async () => {
  server = createServer({ appDir, port: 20000 + Math.floor(Math.random() * 20000) });
  const info = await server.listen();
  base = info.url;
  browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await pinTheme(context, 'sanctuary');
  try {
    await context.grantPermissions(['midi'], { origin: base.replace(/\/$/, '') });
  } catch (err) {
    console.log(`# grantPermissions(midi) not supported here: ${err.message}`);
  }
  // Chrome's save dialog can't be driven headless: make REC use the OPFS sink (the no-picker Chrome fallback).
  await context.addInitScript(() => {
    try {
      delete window.showSaveFilePicker;
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
    } catch {
      /* ignore */
    }
  });
  page = await context.newPage();
  watchConsole(page, consoleErrors);
  await page.goto(base);
  await page.waitForFunction(() => !!window.__rig, null, { timeout: 20000 });
  await page.evaluate(HELPERS);
  await page.evaluate(HOLD_IN_PAGE);
  await installEventDelay();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

test('boots: overlay (if shown) starts audio, controller becomes ready, favicon + mount points, the v6 Perform',
  async () => {
    const overlayVisible = await page.isVisible('#overlay-start');
    if (overlayVisible) await page.click('#overlay-start');
    await page.waitForFunction(() => window.__rig.engine.ctx?.state === 'running', null, { timeout: 15000 });
    await page.waitForFunction(() => window.__rig.controller.status.ready === true, null, { timeout: 90000 });
    await page.waitForFunction(() => !!window.__rig.views?.v6 && !!window.__rig.views.edit, null, { timeout: 30000 });
    assert.equal(await page.isVisible('#overlay-start'), false, 'overlay hidden once audio runs');
    const dom = await page.evaluate(() => ({
      icon: document.querySelector('link[rel=icon]')?.getAttribute('href'),
      mounts: ['view-perform', 'view-edit', 'view-settings', 'toasts', 'overlay-start'].map((id) => !!document.getElementById(id)),
      v6: !!document.querySelector('#view-perform [data-testid="v6-songbar"]'),
      editHidden: document.getElementById('view-edit').hidden,
      settingsHidden: document.getElementById('view-settings').hidden,
      songs: window.__rig.store.navIds().length,
    }));
    assert.ok(dom.icon && dom.icon.endsWith('.svg'));
    const iconRes = await page.request.get(new URL(dom.icon, base).href);
    assert.equal(iconRes.status(), 200);
    assert.deepEqual(dom.mounts, [true, true, true, true, true]);
    assert.equal(dom.v6, true, 'the v6 Perform is mounted');
    assert.equal(dom.editHidden, true);
    assert.equal(dom.settingsHidden, true);
    assert.ok(dom.songs >= 11, `factory setlist seeded (${dom.songs} songs)`);
  });

test('every factory song: cue from the setlist, GO → sound on noteOn(60) → release', async () => {
  const ids = await page.evaluate(() => window.__rig.store.navIds());
  const names = [];
  for (let i = 0; i < ids.length; i++) {
    await pickChip(i);
    await waitSong(ids[i]);
    const s = await currentSong();
    assert.equal(s.index, i);
    assert.equal((await page.textContent('[data-testid="v6-song-name"]')).trim(), s.name);
    await page.waitForFunction((k) => document.querySelector(`[data-testid="v6-sl-${k}"]`)?.classList.contains('now'),
      i, { timeout: 5000 });
    const r = await assertSoundAndRelease(s.name);
    names.push(`${s.name}: out ${r.mainPeak.toFixed(1)} dBFS, slots ${r.tapPeak.toFixed(1)} dBFS, silent ${Math.round(r.tookMs)} ms after noteOff`);
  }
  console.log(`# ${names.join('\n# ')}`);
});

test('Prev / GO step through the setlist and play', async () => {
  await pickChip(0);
  const ids = await page.evaluate(() => window.__rig.store.navIds());
  await waitSong(ids[0]);
  assert.equal(await page.isDisabled('[data-testid="v6-prev"]'), true, 'Prev disabled on the first song');
  await page.click('[data-testid="v6-go"]');
  await waitSong(ids[1]);
  await page.click('[data-testid="v6-go"]');
  await waitSong(ids[2]);
  await assertSoundAndRelease('after GO');
  await page.click('[data-testid="v6-prev"]');
  await waitSong(ids[1]);
  await assertSoundAndRelease('after Prev');
  assert.equal((await currentSong()).index, 1);
  // buttons don't keep focus after a pointer click (Space = sustain)
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
});

test('strip fader drag → engine.getParam(slots.1.gain) + store + localStorage', async () => {
  const ids = await page.evaluate(() => window.__rig.store.navIds());
  await pickChip(0);
  await waitSong(ids[0]);
  const before = await page.evaluate(() => window.__t.param('slots.1.gain'));
  const box = await page.locator('[data-testid="v6-fader-1"] input').boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height * 0.5);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(x, box.y + box.height * (0.5 - 0.035 * k));
  await page.mouse.up();
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => {
    const s = window.__rig.store.currentSong();
    return { engine: window.__t.param('slots.1.gain'), store: s.patch.slots[1].gain, id: s.id };
  });
  assert.ok(r.engine > before, `dragging up raises the gain (${before} → ${r.engine})`);
  assert.ok(Math.abs(r.engine - r.store) < 1e-9, 'engine == store');
  const persisted = await page.evaluate(async (id) => {
    window.__rig.store.persistNow();
    const doc = JSON.parse(localStorage.getItem('rig.v1'));
    return doc.songs[id].patch.slots[1].gain;
  }, r.id);
  assert.ok(Math.abs(persisted - r.store) < 1e-9, 'persisted to localStorage');
  // focus released after the drag (computer keyboard keeps playing)
  assert.equal(await page.evaluate(() => document.activeElement?.type === 'range'), false);
  // the ON tile is the mute: the engine gain goes to 0 and comes back
  await page.evaluate(() => window.__rig.store.set(`songs.${window.__rig.store.currentSong().id}.patch.slots.1.gain`, 0.8));
  await page.waitForTimeout(50);
  await page.click('[data-testid="v6-on-1"]');
  await page.waitForFunction(() => window.__rig.store.currentSong().patch.slots[1].muted === true, null, { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.__t.param('slots.1.gain')), 0);
  await page.click('[data-testid="v6-on-1"]');
  await page.waitForFunction(() => !window.__rig.store.currentSong().patch.slots[1].muted, null, { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.__t.param('slots.1.gain')), 0.8);
});

test('drone key grid → song key (store) → engine.drone.key; Minor; the songbar key follows', async () => {
  const ids = await page.evaluate(() => window.__rig.store.navIds());
  await pickChip(0);
  await waitSong(ids[0]);
  await page.click('[data-testid="v6-sb-tab-drone"]');
  await page.waitForSelector('[data-testid="v6-drone-keys"]', { state: 'visible', timeout: 10000 });
  await page.click('[data-testid="v6-drone-keys"] .key-btn[data-pc="7"]');
  await page.waitForFunction(() => window.__rig.engine.drone?.key?.pc === 7, null, { timeout: 3000 });
  assert.equal((await currentSong()).hearIn, 7);
  assert.equal((await page.textContent('[data-testid="v6-key"]')).trim(), 'G');
  await page.click('[data-testid="v6-drone-quality"] [data-value="true"]');
  await page.waitForFunction(() => window.__rig.engine.drone?.key?.minor === true, null, { timeout: 3000 });
  assert.equal((await page.textContent('[data-testid="v6-key"]')).trim(), 'Gm');
  await page.click('[data-testid="v6-drone-quality"] [data-value="false"]');
  await page.click('[data-testid="v6-drone-keys"] .key-btn[data-pc="0"]');
  await page.waitForFunction(() => window.__rig.engine.drone?.key?.pc === 0 && !window.__rig.engine.drone.key.minor,
    null, { timeout: 3000 });
});

test('transpose −/+ updates the shown value, the key, the song and engine.transpose', async () => {
  const s0 = await currentSong();
  assert.equal(s0.hearIn, s0.playIn);
  // DESIGN-P UI-5: −/+ live in the Key button's popover
  await page.click('[data-testid="v6-key"]');
  await page.waitForSelector('[data-testid="v6-sing"]', { state: 'visible' });
  await page.click('[data-testid="v6-transpose-up"]');
  await page.waitForFunction(() => window.__t.transposeNow() === 1);
  assert.equal((await page.textContent('[data-testid="v6-transpose-val"]')).trim(), '+1');
  assert.equal((await page.textContent('[data-testid="v6-key"]')).trim(), 'Db');
  assert.equal(await page.isVisible('[data-testid="v6-playin"]'), true, 'shows what you play when transposed');
  await page.click('[data-testid="v6-transpose-down"]');
  await page.click('[data-testid="v6-transpose-down"]');
  await page.waitForFunction(() => window.__t.transposeNow() === -1);
  assert.match((await page.textContent('[data-testid="v6-transpose-val"]')).trim(), /^[−-]1$/);
  assert.equal((await page.textContent('[data-testid="v6-key"]')).trim(), 'B');
  await page.click('[data-testid="v6-transpose-up"]');
  await page.waitForFunction(() => window.__t.transposeNow() === 0);
  assert.equal(await page.isVisible('[data-testid="v6-playin"]'), false);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="v6-sing"]', { state: 'hidden' });
});

test('PANIC cuts held + pedalled voices', async () => {
  const ids = await page.evaluate(() => window.__rig.store.navIds());
  const idx = await page.evaluate(() => window.__rig.store.navIds().findIndex((id) => window.__rig.store.getSong(id).name === 'Building Swell'));
  await pickChip(idx);
  await waitSong(ids[idx]);
  const held = await page.evaluate(async () => {
    const c = window.__rig.controller;
    const t = window.__t;
    c.perform.sustain(true);
    for (const n of [48, 55, 60, 64]) c.perform.noteOn(n, 100);
    await t.sleep(900);
    for (const n of [48, 55, 60, 64]) c.perform.noteOff(n);
    await t.sleep(200);
    const level = await t.level(200);
    await t.freshStats(); // bridge: a core stats sample from after the keys went up (web: no wait)
    return { level, voices: t.slotVoices(), pedaled: t.pedaled() };
  });
  assert.ok(held.voices > 0 && held.pedaled > 0, 'pedal holds the chord');
  await page.click('[data-testid="v6-panic"]');
  const r = await page.evaluate(async () => {
    const t = window.__t;
    await t.sleep(400);
    await t.freshStats(); // bridge: the first core stats sample 400 ms or more after Panic (web: no wait)
    const v = t.slotVoices();
    await t.sleep(1100);
    return { voices: v, level: await t.level(200), pedaled: t.pedaled(), pedal: window.__rig.engine.pedal };
  });
  assert.equal(r.voices, 0, 'no live voices 400 ms after Panic');
  assert.equal(r.pedaled, 0);
  assert.equal(r.pedal, false);
  assert.ok(r.level < held.level - 10, `level falls ≥ 10 dB (${held.level.toFixed(1)} → ${r.level.toFixed(1)})`);
});

test('REC start/stop changes state, runs the timer and saves (OPFS fallback in headless Chrome)', async () => {
  const dl = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  await page.click('#btn-rec');
  await page.waitForFunction(() => window.__rig.controller.status.recording === true, null, { timeout: 10000 });
  assert.equal(await page.getAttribute('#btn-rec', 'aria-pressed'), 'true');
  await page.evaluate(() => window.__rig.controller.perform.noteOn(67, 90));
  await page.waitForTimeout(1300);
  // CI-2: the timer counts from when the recorder really started, which lags the click on a loaded box
  await page.waitForFunction(() => /^00:0[1-9]$/.test(document.getElementById('rec-time').textContent), null,
    { timeout: 6000 }).catch(() => {});
  await page.evaluate(() => window.__rig.controller.perform.noteOff(67));
  assert.match(await page.textContent('#rec-time'), /^00:0[1-9]$/);
  await page.click('#btn-rec');
  await page.waitForFunction(() => window.__rig.controller.status.recording === false && window.__rig.recorder.state === 'idle', null, { timeout: 10000 });
  assert.equal(await page.getAttribute('#btn-rec', 'aria-pressed'), 'false');
  await page.waitForSelector('.toast[data-kind=ok]', { timeout: 5000 });
  const d = await dl;
  if (d) assert.match(d.suggestedFilename(), /^Rig .*\.wav$/);
  await clearToasts();
});

test('no console errors on the main page', () => {
  assert.deepEqual(consoleErrors, [], consoleErrors.join('\n'));
});

test('first run without autoplay permission: "Click anywhere to start audio" overlay → audio runs', async () => {
  const b2 = await chromium.launch({ channel: 'chromium', headless: true });
  const errs = [];
  try {
    const ctx2 = await b2.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await ctx2.newPage();
    watchConsole(p2, errs);
    await p2.goto(base);
    await p2.waitForFunction(() => !!window.__rig);
    await p2.waitForTimeout(900);
    const state = await p2.evaluate(() => window.__rig.engine.ctx?.state);
    const overlay = await p2.isVisible('#overlay-start');
    if (state === 'running') {
      assert.equal(overlay, false, 'no overlay when audio already runs');
      console.log('# this headless build allows autoplay without a gesture; overlay correctly stayed hidden');
    } else {
      assert.equal(overlay, true, `overlay shown while the context is ${state}`);
      await p2.screenshot({ path: path.join(shots, 'start-overlay.png') });
      await p2.mouse.click(700, 450);
      await p2.waitForFunction(() => window.__rig.engine.ctx.state === 'running', null, { timeout: 10000 });
      await p2.waitForFunction(() => document.getElementById('overlay-start').hidden, null, { timeout: 5000 });
    }
    await p2.waitForFunction(() => window.__rig.controller.status.songId !== null, null, { timeout: 30000 });
  } finally {
    await b2.close();
  }
  assert.deepEqual(errs, [], errs.join('\n'));
});
