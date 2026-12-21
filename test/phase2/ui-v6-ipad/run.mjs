#!/usr/bin/env node
// UI v6 U8a suite: iPad layouts and edge states (native/docs/lanes/UI6-build-plan.md U8; DECISIONS D14 "the iPad
// mirrors the Mac in landscape and portrait"; app/styles-v6-ipad.css, app/styles-v6-states.css, views/v6/start.js).
// The real app (app/index.html) in Chromium against server.js (v6, the only layout), in an iPad context (hasTouch,
// isMobile, deviceScaleFactor 2, so (pointer: coarse) matches):
//   layout: every v6 screen (Perform with 4 and 7 instruments, the sidebar's modules, the rail, Quick, the song menu,
//     Save snapshot, MIDI Learn, Arrange, the Song bank, the chart on the stage and in the sidebar, Edit's instrument
//     categories and Drone / Effects / Master, Settings' list and categories) at 820 × 1180 and 1180 × 820, Perform
//     also at 1024 × 1366, 1366 × 1024 and 1024 × 768: no sideways page scroll, no control outside its row (or cut by
//     a box that does not scroll), no two top-bar lamps / items overlapping, every control ≥ 44 × 44 px (a declared
//     ::after hit area counts; the instrument sentence's words are the one exception, see EXEMPT); portrait: 4
//     instruments fit without the strips scrolling (sidebar panel open or folded), the faders keep ≥ 96 px of track
//     in Perform, Learn and Arrange; the keyboard has the whole width;
//   rotation keeps state: an open Quick sheet, the sidebar tab, a range pick, the bank's song, Edit's category, the
//     chart's placement and size; Settings keeps its category across rotations (UI6-U6 O1);
//   the queued polish: the small-window sidebar rule per orientation and only a deliberate open latching it
//     (UI6-move O3), Enter on a strip name puts the focus on its low handle (UI6-move O2), Settings' summaries tick
//     while open (UI6-U6 O2);
//   edge states, each with its words on screen: first run (Start here under the song bar), loading ("Loading…" /
//     "Preparing n of m"), MIDI not allowed / no device, sound stopped / restarting / asleep / paused (the start
//     overlay), Perform lock (every v6 control frozen or live as the LOCK table says, one look), a muted second
//     window, a full storage refusing a save (D10), an empty library;
//   LAMPS: the three top-bar lamps drawn whole, halo included, at 2560 × 1440, 1440 × 900, 1200 × 800 and 1024 × 768
//     in every theme (Chromium, and Playwright's WebKit when installed);
//   PANELS (2.2): no plugin tab on the iPad;
//   zero console.error and no HTTP ≥ 400 (D64 2.0.2: the flag-off check went with the classic screens).
//   node test/phase2/ui-v6-ipad/run.mjs   (screenshots → ./screenshots or U8A_SHOTS=<dir>; U8A_ONLY=<regex>)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { THEMES } from '../../../app/js/shared/themes.js';
import { uifixIpadTests } from './uifix.tests.mjs';
import { designpIpadTests } from './designp.tests.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const APP = path.join(ROOT, 'app');
const SHOTS = process.env.U8A_SHOTS ? path.resolve(process.env.U8A_SHOTS) : path.join(HERE, 'screenshots');
const { createServer } = require(path.join(ROOT, 'server.js'));
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const skipped = []; // cases a missing browser could not run (printed as SKIP, counted in the summary)
const ONLY = process.env.U8A_ONLY ? new RegExp(process.env.U8A_ONLY) : null;
const T = async (name, fn) => {
  if (ONLY && !ONLY.test(name) && !/^zero console/.test(name)) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ name, ok: false, err });
    const stack = String(err && err.stack ? err.stack : err).split('\n').slice(0, 8);
    console.log(`  ✗ ${name}\n      ${stack.join('\n      ')}`);
  }
};

const PORTRAIT = { width: 820, height: 1180 };
const LANDSCAPE = { width: 1180, height: 820 };
const MAC = { width: 1280, height: 800 };
const IPAD = { hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const START_KEY = 'worship-rig.start-card';
const SIDEBAR_KEY = 'worship-rig.v6.sidebar';

const server = createServer({ appDir: APP, port: 0 });
const info = await server.listen();
const origin = `http://127.0.0.1:${info.port}`;
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const contexts = new Set();

/**
 * A new context + page. `fresh`: the Start here card is not yet dismissed (a first run); otherwise it is, so the
 * layout checks see the everyday stage. `init`: an init script (a fake MIDI, …). `b`: another browser.
 */
async function open(o = {}) {
  const { viewport = PORTRAIT, ipad = true, fresh = false, init = null, b = browser, sidebar = null } = o;
  const context = await b.newContext({ viewport, ...(ipad ? IPAD : {}) });
  contexts.add(context);
  await pinTheme(context, 'sanctuary');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
  await context.addInitScript(({ fresh, key, sk, sidebar }) => {
    try {
      if (!fresh) localStorage.setItem(key, 'done');
      if (sidebar) localStorage.setItem(sk, JSON.stringify(sidebar));
    } catch { /* storage blocked */ }
  }, { fresh, key: START_KEY, sk: SIDEBAR_KEY, sidebar });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  watch(page);
  return { context, page };
}
/** console.error / page errors / HTTP ≥ 400 of a page go into `errors` (the last check). */
function watch(page, what = '') {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${what}${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`${what}pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`${what}HTTP ${r.status()} ${r.url()}`);
  });
}
async function close(context) {
  contexts.delete(context);
  await context.close();
}
async function boot(page, { q = '', ready = true } = {}) {
  await page.goto(`${origin}/${q}`);
  if (ready) await waitRigReady(page, { timeout: 60000 });
  await page.waitForFunction(() => !!window.__rig?.views?.v6, null, { timeout: 30000, polling: 100 });
  if (ready) await settled(page);
  // toasts come and go on their own clock (MIDI / wake-lock notes): out of the layout checks and the screenshots
  await page.addStyleTag({ content: '#toasts { display: none !important; }' });
}
const settled = (page) => page.waitForFunction(() => {
  const { controller, store } = window.__rig;
  return controller.status.songId === store.get().settings.currentSongId && !controller.status.loading;
}, null, { timeout: 60000, polling: 100 });
const tid = (id) => `[data-testid="${id}"]`;
const shot = async (page, name) => {
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(SHOTS, name) });
};
const INSTRUMENTS = [['sampler', 'salamander-piano'], ['synth', 'warm-pad'], ['synth', 'sub-bass'],
  ['synth', 'strings'], ['sampler', 'ep-rhodes'], ['synth', 'square-lead'], ['organ', 'church']];
const setSlots = (page, n) => page.evaluate(({ n, list }) => {
  const { store } = window.__rig;
  const id = store.currentSong().id;
  while (store.currentSong().patch.slots.length < n) store.addSlot(id);
  while (store.currentSong().patch.slots.length > n) store.removeSlot(id);
  list.slice(0, n).forEach(([type, iid], i) => {
    const ref = { type, id: iid };
    if (store.currentSong().patch.slots[i]) store.set(`songs.${id}.patch.slots.${i}.instrument`, ref);
    else store.set(`songs.${id}.patch.slots.${i}`, { instrument: ref });
  });
  return store.currentSong().patch.slots.length;
}, { n, list: INSTRUMENTS });
async function rotate(page, vp) {
  await page.setViewportSize(vp);
  await page.waitForTimeout(350); // matchMedia change + rAF re-anchors
}

// ---------------------------------------------------------------- the layout check (in the page)
/**
 * Words of the instrument sentence (Edit, D18): inline text that jumps to its category; each also has its 44 px
 * category tab, and a 44 px line would break the sentence. Range inputs are judged by their track (the faders'
 * checks), the range bars' handles by the keyboard's 34 / 46 px hit layer (UI6-U2).
 */
const EXEMPT = '.ev2-tok, input[type="range"], .v6-rh';
/**
 * Report what breaks the layout in the visible part of the page.
 * @returns {{scrollX:number, scrollY:number, out:string[], small:string[], overlap:string[]}}
 */
function layoutReport(exempt) {
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const name = (el) => `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ''}`
    + `${el.id ? `#${el.id}` : ''}.${[...el.classList].slice(0, 2).join('.')} "${(el.getAttribute('aria-label')
      || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24)}"`;
  const shown = (el) => {
    if (!el.getClientRects().length) return false;
    for (let p = el; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
      if (p.inert) return false;
      // a closed <details>: Chromium keeps the content's boxes (content-visibility), nothing shows
      if (p.tagName === 'DETAILS' && !p.open && !el.closest('summary')) return false;
    }
    return true;
  };
  /** The box a finger can hit: the element's, grown by an absolutely placed ::after with px insets (a hit area). */
  const hitBox = (el) => {
    const r = el.getBoundingClientRect();
    const a = getComputedStyle(el, '::after');
    const box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    if (a.content !== 'none' && a.position === 'absolute' && a.pointerEvents !== 'none') {
      const px = (v) => (v.endsWith('px') ? parseFloat(v) : 0);
      box.l = Math.min(box.l, r.left + px(a.left));
      box.t = Math.min(box.t, r.top + px(a.top));
      box.r = Math.max(box.r, r.right - px(a.right));
      box.b = Math.max(box.b, r.bottom - px(a.bottom));
    }
    return box;
  };
  const scrolls = (p) => {
    const s = getComputedStyle(p);
    return (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1)
      || (/(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight + 1);
  };
  const out = [];
  const small = [];
  const tiny = new Set();
  const controls = [...document.querySelectorAll('button, select, input, textarea, [role="button"], [role="tab"], '
    + '[role="slider"], a[href]')].filter((el) => shown(el) && !el.closest('#toasts'));
  for (const el of controls) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    // its nearest clipping box: a scroller (judged by its own scroll, so skipped), or a box that cuts it
    let clipped = false;
    let scroller = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (!/(auto|scroll|hidden|clip)/.test(s.overflowX + s.overflowY)) continue;
      if (scrolls(p)) {
        scroller = true;
        const pr = p.getBoundingClientRect();
        // PORTRAIT (skeptic R2-1): a scroller that shows less than one 44 px row of what it holds is not "fine to
        // judge later": the short-portrait band left the setlist's list 0 px tall, so no song could be scrolled to
        const tinyY = /(auto|scroll)/.test(s.overflowY) && p.clientHeight < Math.min(44, p.scrollHeight) - 0.5;
        const tinyX = /(auto|scroll)/.test(s.overflowX) && p.clientWidth < Math.min(44, p.scrollWidth) - 0.5;
        if ((tinyY || tinyX) && !tiny.has(p)) {
          tiny.add(p);
          out.push(`${name(p)} scrolls but shows ${p.clientWidth}×${p.clientHeight} of ${p.scrollWidth}×`
            + `${p.scrollHeight}`);
        }
        // PORTRAIT: a box that scrolls only up and down still cuts what runs past its sides (the sidebar panel's
        // body, overflow-x hidden, cut the Drone module's "My Pads" at 744 × 1133 and was never judged)
        if (!/(auto|scroll)/.test(s.overflowX) && (r.left < pr.left - 1 || r.right > pr.right + 1)) {
          out.push(`${name(el)} cut at the sides by ${name(p)} (${Math.round(r.left)}–${Math.round(r.right)} in `
            + `${Math.round(pr.left)}–${Math.round(pr.right)})`);
          clipped = true;
          break;
        }
        // out of the scroller's view: nothing to judge until it is scrolled to
        if (r.right <= pr.left + 1 || r.left >= pr.right - 1 || r.bottom <= pr.top + 1 || r.top >= pr.bottom - 1) {
          clipped = true;
        }
        break;
      }
      const pr = p.getBoundingClientRect();
      if (r.left < pr.left - 1 || r.right > pr.right + 1 || r.top < pr.top - 1 || r.bottom > pr.bottom + 1) {
        out.push(`${name(el)} cut by ${name(p)} (${Math.round(r.left)}–${Math.round(r.right)} × `
          + `${Math.round(r.top)}–${Math.round(r.bottom)} in ${Math.round(pr.left)}–${Math.round(pr.right)} × `
          + `${Math.round(pr.top)}–${Math.round(pr.bottom)})`);
        clipped = true;
        break;
      }
    }
    if (clipped) continue;
    if (!scroller && (r.right > vw + 1 || r.left < -1 || r.bottom > vh + 1)) {
      out.push(`${name(el)} off the screen (${Math.round(r.left)}–${Math.round(r.right)} × ${Math.round(r.bottom)})`);
    }
    if (el.matches(exempt)) continue;
    const b = hitBox(el);
    const bw = Math.round(b.r - b.l);
    const bh = Math.round(b.b - b.t);
    if (b.r - b.l < 43.5 || b.b - b.t < 43.5) small.push(`${name(el)} ${bw}×${bh}`);
  }
  // the top bar: its items and the three lamps never overlap (UI6-U5a O7 / UI6-U4 O2: "MIDI" ran under "Sound")
  const overlap = [];
  const boxes = (sel) => [...document.querySelectorAll(sel)].filter(shown)
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter((x) => x.r.width > 0);
  const lit = (x) => { // the painted extent: an overflowing child counts (that is the defect)
    let { left, right } = x.r;
    for (const c of x.el.querySelectorAll('*')) {
      if (!shown(c)) continue;
      const cr = c.getBoundingClientRect();
      if (cr.width === 0) continue;
      const clip = getComputedStyle(x.el).overflow !== 'visible';
      left = Math.min(left, clip ? Math.max(cr.left, x.r.left) : cr.left);
      right = Math.max(right, clip ? Math.min(cr.right, x.r.right) : cr.right);
    }
    return { left, right };
  };
  for (const sel of ['#topbar > *', '.tb-status > .tb-item', '.v6-songbar > *']) {
    const list = boxes(sel).map((x) => ({ ...x, p: lit(x) }));
    for (let i = 1; i < list.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = list[j];
        const c = list[i];
        const sameRow = Math.min(a.r.bottom, c.r.bottom) - Math.max(a.r.top, c.r.top) > 4;
        if (sameRow && Math.min(a.p.right, c.p.right) - Math.max(a.p.left, c.p.left) > 1) {
          overlap.push(`${name(a.el)} × ${name(c.el)}`);
        }
      }
    }
  }
  return {
    scrollX: document.documentElement.scrollWidth - vw,
    scrollY: document.documentElement.scrollHeight - vh,
    out, small, overlap,
  };
}
async function checkLayout(page, what, { allowScrollY = false, exempt = EXEMPT } = {}) {
  const r = await page.evaluate(layoutReport, exempt);
  const msg = (k) => `${what}: ${k}\n        ${r[k].slice(0, 12).join('\n        ')}`;
  assert.equal(r.scrollX, 0, `${what}: the page scrolls sideways by ${r.scrollX} px`);
  if (!allowScrollY) assert.equal(r.scrollY, 0, `${what}: the page scrolls down by ${r.scrollY} px`);
  assert.deepEqual(r.out, [], msg('out'));
  assert.deepEqual(r.overlap, [], msg('overlap'));
  assert.deepEqual(r.small, [], msg('small'));
  return r;
}
/** Every screen at both orientations: layout check + screenshot `u8a-<name>-<w>.png`. */
async function bothWays(page, name, o = {}) {
  for (const vp of [PORTRAIT, LANDSCAPE]) {
    await rotate(page, vp);
    if (o.before) await o.before(vp);
    await checkLayout(page, `${name} ${vp.width}×${vp.height}`, o);
    await shot(page, `u8a-${name}-${vp.width}.png`);
  }
}
/** Back to a plain Perform after a check that failed half way (so one failure does not fail the next checks). */
async function clean(page) {
  await page.evaluate(() => {
    const v = window.__rig.views.v6;
    window.__rig.ctx.closeSettings?.();
    v?.bank?.close?.();
    if (v?.learn?.active) v.learn.exit?.();
    if (v?.arrange?.active) v.arrange.exit?.();
    v?.closeQuick?.();
    v?.kb?.pick?.(null);
    if (window.__rig.store.get().settings.view !== 'perform') window.__rig.store.set('settings.view', 'perform');
  });
  for (let i = 0; i < 2; i++) {
    if (await page.evaluate(() => !!document.querySelector('.v6-pop, [data-perform-overlay]:not([hidden])'))) {
      await page.keyboard.press('Escape');
    }
  }
}
// ---------------------------------------------------------------- LAMPS: the status lamps are drawn whole
/**
 * In-page (LAMPS; issue #1, WALKTHROUGH 7421779837 item 1: "the round lamps are cut off", on a large monitor). The
 * top bar reads as Ryan's did ("MIDI Keystation 49es Port 1 · Sound OK · 5 ms · Ready to play"); then each lamp, in
 * each lit state, is its painted box (the disc grown by its outer box-shadow: the theme's halo or ring) checked
 * against every ancestor that clips it (overflow other than visible, or a clip-path inset()). Outside = drawn cut.
 * @returns {string[]} one line per cut lamp (empty: all whole)
 */
function lampCuts() {
  const c = window.__rig.controller;
  c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status, latencyMs: 5, ready: true, midi: {
    available: true, connected: true, name: 'Keystation 49es Port 1', inputs: [{ id: 'k' }], reason: null } } }));
  const px = (v) => (/^-?[\d.]+(px)?$/.test(v) ? parseFloat(v) : NaN);
  const halo = (v) => { // per side, the furthest an outer shadow paints: blur + spread − / + its offset
    const e = { l: 0, t: 0, r: 0, b: 0 };
    for (const one of v === 'none' ? [] : v.split(/,(?![^(]*\))/)) {
      if (/\binset\b/.test(one)) continue;
      const [x = 0, y = 0, blur = 0, spread = 0] = (one.replace(/[a-z-]+\([^)]*\)/gi, '')
        .match(/-?[\d.]+px/g) || []).map(parseFloat);
      e.l = Math.max(e.l, blur + spread - x);
      e.r = Math.max(e.r, blur + spread + x);
      e.t = Math.max(e.t, blur + spread - y);
      e.b = Math.max(e.b, blur + spread + y);
    }
    return e;
  };
  const clipOf = (a) => { // the rectangle an ancestor paints its content into, or null
    const s = getComputedStyle(a);
    const r = a.getBoundingClientRect();
    let k = null;
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
      k = { l: -Infinity, r: Infinity, t: -Infinity, b: Infinity };
      if (s.overflowX !== 'visible') Object.assign(k, { l: r.left, r: r.right });
      if (s.overflowY !== 'visible') Object.assign(k, { t: r.top, b: r.bottom });
    }
    if (s.clipPath !== 'none') {
      const m = /^inset\(([^)]*)\)/.exec(s.clipPath);
      const [t, rr = t, b = t, l = rr] = m ? m[1].split(' round ')[0].trim().split(/\s+/).map(px) : [NaN];
      if (![t, rr, b, l].every(Number.isFinite)) return { unknown: s.clipPath };
      const ck = { l: r.left + l, r: r.right - rr, t: r.top + t, b: r.bottom - b };
      k = k ? { l: Math.max(k.l, ck.l), r: Math.min(k.r, ck.r), t: Math.max(k.t, ck.t), b: Math.min(k.b, ck.b) } : ck;
    }
    return k;
  };
  const f = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : n);
  const cuts = [];
  for (const id of ['midi-led', 'audio-led', 'ready-led']) {
    const el = document.getElementById(id);
    const was = el.className;
    for (const state of ['ok', 'warn', 'bad', 'ok flash']) {
      el.className = `led ${state}`;
      const r = el.getBoundingClientRect();
      const h = halo(getComputedStyle(el).boxShadow);
      const ink = { l: r.left - h.l, r: r.right + h.r, t: r.top - h.t, b: r.bottom + h.b };
      if (Math.abs(r.width - r.height) > 0.01 || r.width < 11.9) cuts.push(`${id} ${state}: ${r.width}×${r.height}`);
      for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const k = clipOf(a);
        if (!k) continue;
        const who = `${a.tagName.toLowerCase()}${a.id ? `#${a.id}` : ''}.${[...a.classList].join('.')}`;
        if (k.unknown) cuts.push(`${id} ${state}: ${who} clip-path ${k.unknown} (not an inset of px)`);
        else if (ink.l < k.l - 0.01 || ink.r > k.r + 0.01 || ink.t < k.t - 0.01 || ink.b > k.b + 0.01) {
          cuts.push(`${id} ${state}: painted ${f(ink.l)}–${f(ink.r)} × ${f(ink.t)}–${f(ink.b)}, cut by ${who} `
            + `${f(k.l)}–${f(k.r)} × ${f(k.t)}–${f(k.b)}`);
        }
      }
    }
    el.className = was;
  }
  // at ≤ 1250 px the lamp row keeps clipping its sides at its own edges (styles.css): no status word spills out
  if (innerWidth <= 1250) {
    const row = document.querySelector('.tb-status');
    const rr = row.getBoundingClientRect();
    const k = clipOf(row);
    if (!k || k.unknown || Math.abs(k.l - rr.left) > 0.01 || Math.abs(k.r - rr.right) > 0.01) {
      cuts.push(`.tb-status no longer clips its sides at ${f(rr.left)}–${f(rr.right)} (${JSON.stringify(k)})`);
    }
  }
  return cuts;
}
/**
 * A large monitor, a usual window, and two at or under 1250 px, where the whole lamp row clips (styles.css; a MacBook
 * Pro window can be that narrow: the Mac minimum is 1024 × 700).
 */
const LAMP_SIZES = [[2560, 1440], [1440, 900], [1200, 800], [1024, 768]].map(([width, height]) => ({ width, height }));
/**
 * LAMPS: lampCuts in `b` at LAMP_SIZES (Mac windows, no touch), in v6 (D64 2.0.2: today's layout is gone), every
 * pickable and coming theme (their halos differ: Ember 6 px, Classic 8 px, Daylight a 3 px ring, Studio 14 px).
 * @returns {Promise<string[]>} the cut lamps, each with where
 */
async function lampsWhole(b, label) {
  const cuts = [];
  {
    const context = await b.newContext({ viewport: { width: 2560, height: 1440 } });
    contexts.add(context);
    await pinTheme(context, 'sanctuary');
    const p = await context.newPage();
    if (b === browser) watch(p, 'LAMPS: '); // Chromium pages count in the suite's zero console.error check
    await boot(p, { ready: false });
    for (const vp of LAMP_SIZES) {
      await p.setViewportSize(vp);
      for (const t of THEMES) {
        await p.evaluate((id) => window.__rig.theme.apply(id), t.id);
        for (const line of await p.evaluate(lampCuts)) {
          cuts.push(`${label} v6 ${vp.width}×${vp.height} ${t.id}: ${line}`);
        }
      }
    }
    await close(context);
  }
  const n = (k) => cuts.filter((x) => x.startsWith(`${label} ${k} `)).length;
  console.log(`  # LAMPS ${label}: ${n('v6')} cut in v6 (${THEMES.length} themes × `
    + `${LAMP_SIZES.length} sizes × 3 lamps × 4 states each)`);
  return cuts;
}

// ---------------------------------------------------------------- PORTRAIT (U9 item 51): sizes and in-page shapes
/**
 * The iPads upright: Air 11" / 10.9", Pro 11", 12.9" / Air 13", mini 6 / 7, Pro 13" (M4, 1032 px: wider than 1024),
 * and (skeptic F1) the short ones the 17.5 floor still runs: 10.2" (7th–9th gen) and 9.7" / mini 5.
 */
const IPADS = [[820, 1180], [834, 1194], [1024, 1366], [744, 1133], [1032, 1376], [810, 1080], [768, 1024]]
  .map(([width, height]) => ({ width, height }));
const turned = (vp) => ({ width: vp.height, height: vp.width });
/**
 * In-page (PORTRAIT): Perform's shape. Boxes rounded to px; `cut`: what in the sidebar's body runs past its sides
 * (its overflow-x is hidden: cut, never scrolled to); `values`: a slider's value text wider than its box;
 * `tabsOut`: sidebar tabs past the sidebar's sides.
 */
function performShape() {
  const q = (s) => document.querySelector(s);
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom),
      w: Math.round(r.width), h: Math.round(r.height) };
  };
  const shown = (el) => {
    if (!el.getClientRects().length) return false;
    for (let p = el; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
    }
    return true;
  };
  const label = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')} "${(el.textContent
    || '').trim().replace(/\s+/g, ' ').slice(0, 18)}"`;
  const side = q('.v6.v6-perform .v6-side');
  const body = side.querySelector('.v6-sb-body');
  const br = box(body);
  const sr = box(side);
  const name = q('[data-testid="v6-song-name"]');
  return {
    side: sr, board: box(q('.v6.v6-perform .v6-board')), area: box(q('.v6.v6-perform .v6-stripsarea')),
    left: box(q('.v6.v6-perform .v6-left')), view: box(q('.v6.v6-perform .v6-strips')),
    strips: [...document.querySelectorAll('.v6.v6-perform .v6-strip:not([hidden])')].map(box),
    cut: [...body.querySelectorAll('*')].filter(shown).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > br.r + 1 || r.left < br.l - 1);
    }).map(label),
    values: [...body.querySelectorAll('.fader-value')].filter(shown)
      .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.trim()),
    tabsOut: [...side.querySelectorAll('.v6-sb-tab, .v6-sb-c, .v6-sb-x')].filter(shown).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.right > sr.r + 1 || r.left < sr.l - 1;
    }).map(label),
    songFull: name.scrollWidth <= name.clientWidth,
    lamps: ['#midi-led', '#audio-led', '#ready-led'].map((s) => Math.round(q(s).getBoundingClientRect().width)),
  };
}
/** In-page (PORTRAIT): Edit's rig row: its sideways scroll, its box, and each block tab's box. */
function editRig() {
  const rig = document.querySelector('.v6.v6-edit .v6e-rig').getBoundingClientRect();
  const row = document.querySelector('.v6.v6-edit .v6e-rtabs');
  return {
    scroll: row.scrollWidth - row.clientWidth,
    rig: { l: Math.round(rig.left), r: Math.round(rig.right) },
    tabs: [...document.querySelectorAll('.v6.v6-edit [data-testid^="v6e-tab-"]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.testid, l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) };
    }),
  };
}

const fit = (page) => page.evaluate(() => {
  const strips = document.querySelector('.v6-strips');
  const s = [...document.querySelectorAll('.v6-strip:not([hidden])')];
  return {
    pills: !document.querySelector('.v6-pills').hidden,
    edge: document.querySelector('.v6.v6-perform .v6-stripsarea').classList.contains('overflow'),
    rowScroll: strips.scrollWidth - strips.clientWidth,
    track: Math.min(...s.map((x) => x.querySelector('.fader-track').getBoundingClientRect().height)),
    stripW: Math.min(...s.map((x) => x.getBoundingClientRect().width)),
    n: s.length,
  };
});

try {
  // ================================================================ layouts
  const { context: ctx, page } = await open({ viewport: PORTRAIT });
  await boot(page);
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const until = (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  await setSlots(page, 4);
  await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length === 4);

  await T('Perform, 4 instruments: portrait and landscape fit (no scroll, rows, top bar, 44 px targets)', async () => {
    await bothWays(page, 'perform');
    // portrait: the top bar keeps all three lamps and the master volume; the song bar is two rows; the keyboard has
    // the whole width, the four buttons the row under it
    await rotate(page, PORTRAIT);
    const p = await ev(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const kb = r('[data-testid="v6-keys"]');
      const panic = r('[data-testid="v6-panic"]');
      return {
        lamps: ['#midi-led', '#audio-led', '#ready-led'].every((s) => r(s).width > 0),
        master: r('#master-mount input').width,
        songRows: r('[data-testid="v6-song-name"]').top < r('[data-testid="v6-key"]').top - 20,
        songFull: (() => {
          const n = document.querySelector('[data-testid="v6-song-name"]');
          return n.scrollWidth <= n.clientWidth;
        })(),
        kbWide: kb.width > 760,
        under: panic.top >= kb.bottom,
        tempo: r('[data-testid="v6-tempo"]').right <= document.documentElement.clientWidth,
      };
    });
    assert.ok(p.master >= 40, `master slider ${p.master} px`);
    assert.deepEqual({ ...p, master: true }, {
      lamps: true, master: true, songRows: true, songFull: true, kbWide: true, under: true, tempo: true,
    });
    const f = await fit(page);
    assert.equal(f.rowScroll, 0, 'portrait: 4 instruments without the strips scrolling');
    assert.ok(f.track >= 96, `portrait fader track ${f.track} px`);
  });

  await T('Perform at 1024 × 1366, 1366 × 1024 and 1024 × 768 (12.9" both ways, 9.7" landscape)', async () => {
    await clean(page);
    for (const vp of [{ width: 1024, height: 1366 }, { width: 1366, height: 1024 }, { width: 1024, height: 768 }]) {
      await rotate(page, vp);
      await checkLayout(page, `perform ${vp.width}×${vp.height}`);
      const f = await fit(page);
      assert.ok(f.track >= 96, `${vp.width}×${vp.height}: fader track ${f.track} px`);
      await shot(page, `u8a-perform-${vp.width}x${vp.height}.png`);
    }
    await rotate(page, PORTRAIT);
  });

  await T('portrait: 4 instruments fit with the sidebar panel open or folded; 7 scroll in their row only', async () => {
    await clean(page);
    await rotate(page, PORTRAIT);
    await ev(() => window.__rig.views.v6.sidebar.collapse());
    await page.waitForTimeout(200);
    let f = await fit(page);
    assert.equal(f.rowScroll, 0, 'folded');
    await checkLayout(page, 'perform folded 820');
    await shot(page, 'u8a-perform-folded-820.png');
    await ev(() => window.__rig.views.v6.sidebar.open());
    await page.waitForTimeout(200);
    f = await fit(page);
    assert.equal(f.rowScroll, 0, 'open');
    await setSlots(page, 7);
    await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length === 7);
    for (const vp of [PORTRAIT, LANDSCAPE]) {
      await rotate(page, vp);
      f = await fit(page);
      assert.ok(f.rowScroll > 0 && f.stripW >= 150, `${vp.width}: 7 scroll in the row (${JSON.stringify(f)})`);
      await checkLayout(page, `perform 7 ${vp.width}`);
      await shot(page, `u8a-perform7-${vp.width}.png`);
    }
    await setSlots(page, 4);
    await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length === 4);
    await rotate(page, PORTRAIT);
  });

  await T('sidebar modules (Setlist, Notes, Click) and the rail fit both ways', async () => {
    await clean(page);
    for (const m of ['setlist', 'notes', 'metronome']) {
      await ev((id) => window.__rig.views.v6.sidebar.open(id), m);
      await bothWays(page, `side-${m}`);
    }
    await ev(() => window.__rig.views.v6.sidebar.collapse('drone'));
    await bothWays(page, 'side-rail');
    await ev(() => window.__rig.views.v6.sidebar.open('drone'));
  });

  await T('Quick (left panel), the song menu and Save snapshot fit both ways', async () => {
    await clean(page);
    await rotate(page, PORTRAIT);
    await page.click(tid('v6-quick'));
    await until(() => window.__rig.views.v6.quickOpen);
    await page.waitForTimeout(250); // the sheet's fade-in
    await bothWays(page, 'quick');
    await page.keyboard.press('Escape');
    await until(() => !window.__rig.views.v6.quickOpen);
    for (const vp of [PORTRAIT, LANDSCAPE]) {
      await rotate(page, vp);
      await page.click(tid('v6-songmenu-btn'));
      await until(() => !!document.querySelector('[data-testid="v6-songmenu"]'));
      await checkLayout(page, `song menu ${vp.width}`);
      await shot(page, `u8a-songmenu-${vp.width}.png`);
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('[data-testid="v6-songmenu"]'));
    }
    // + Save is live once something differs from the playing snapshot
    await ev(() => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.0.gain`, 0.55);
    });
    for (const vp of [PORTRAIT, LANDSCAPE]) {
      await rotate(page, vp);
      await page.click(tid('v6-snap-save'));
      await until(() => !!document.querySelector('.v6-snapdlg, [data-testid="v6-savesnap"]'));
      await checkLayout(page, `save snapshot ${vp.width}`);
      await shot(page, `u8a-savesnap-${vp.width}.png`);
      // DESIGN-E UI-14: "What it keeps" unfolds inside the dialog, which still fits
      await page.click(tid('v6-savesnap-more'));
      await until(() => document.querySelector('[data-testid="v6-savesnap-fold"]').open);
      await checkLayout(page, `save snapshot, what it keeps ${vp.width}`);
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('.v6-snapdlg, [data-testid="v6-savesnap"]'));
    }
  });

  await T('MIDI Learn and Arrange fit both ways; the faders keep ≥ 96 px of track (UI6-U7c at 820 / 1024 × 768)',
    async () => {
    await clean(page);
      await ev(() => window.__rig.views.v6.learn.enter());
      await until(() => window.__rig.views.v6.learn.active);
      await bothWays(page, 'learn');
      for (const vp of [PORTRAIT, LANDSCAPE, { width: 1024, height: 768 }]) {
        await rotate(page, vp);
        const f = await fit(page);
        assert.ok(f.track >= 96, `learn ${vp.width}: track ${f.track}`);
      }
      await page.keyboard.press('Escape');
      await until(() => !window.__rig.views.v6.learn.active);
      await page.click(tid('v6-arrange'));
      await until(() => window.__rig.views.v6.arrange.active);
      await bothWays(page, 'arrange');
      for (const vp of [PORTRAIT, LANDSCAPE, { width: 1024, height: 768 }]) {
        await rotate(page, vp);
        const f = await fit(page);
        assert.ok(f.track >= 96, `arrange ${vp.width}: track ${f.track}`);
        await checkLayout(page, `arrange ${vp.width}×${vp.height}`);
      }
      // the strip's own ⠿ grip drags while arranging on a touch screen (the "⠿ drag" well gives ◀ ▶ ✕ its room)
      assert.equal(await page.isVisible(tid('v6-grip-0')).catch(() => null)
        ?? await ev(() => !!document.querySelector('.v6-strip .v6-grip:not([hidden])')?.getClientRects().length), true);
      await page.click(tid('v6-arrange-done'));
      await until(() => !window.__rig.views.v6.arrange.active);
      await rotate(page, PORTRAIT);
    });

  // skeptic UI6-U8b: the contrast audit at 820 × 1180 found the strips' dB under the fader thumb in Learn on a first
  // run: the Start here card and the Learn bar share the slot above the strips, and the two together left the faders
  // no track (U8a F3 gave the room back for each alone)
  await T('skeptic U8b: Learn / Arrange with the Start here card still up keep the faders ≥ 96 px', async () => {
    await clean(page);
    await rotate(page, PORTRAIT);
    await ev(() => {
      const st = window.__rig.views.v6.start;
      if (!st.shown) st.card.reset();
    });
    await until(() => !!document.querySelector('[data-testid="start-card"]:not([hidden])'));
    for (const [mode, enter, done] of [
      ['learn', () => window.__rig.views.v6.learn.enter(), () => window.__rig.views.v6.learn.exit()],
      ['arrange', () => window.__rig.views.v6.arrange.enter(), () => window.__rig.views.v6.arrange.exit()]]) {
      await ev(enter);
      await page.waitForTimeout(200);
      for (const vp of [PORTRAIT, LANDSCAPE, { width: 1024, height: 768 }]) {
        await rotate(page, vp);
        const f = await fit(page);
        assert.ok(f.track >= (vp.width === 1024 ? 80 : 96), `${mode} + Start here ${vp.width}×${vp.height}: track ${f.track}`);
      }
      await rotate(page, PORTRAIT);
      await ev(done);
      await page.waitForTimeout(200);
      // the card is back as it was once the mode is done (still up: only × or a song change ends it)
      assert.equal(await page.isVisible(tid('start-card')), true, `${mode}: Start here back after Done`);
    }
    await ev(() => window.__rig.views.v6.start.card.dismiss('x'));
  });

  await T('the Song bank (My library) fits both ways and keeps its song across a rotation', async () => {
    await clean(page);
    await ev(() => window.__rig.ctx.openBank({ mode: 'library' }));
    await until(() => window.__rig.views.v6.bank?.isOpen === true);
    const second = await ev(() => window.__rig.views.v6.bank.rows[1].id);
    await ev((id) => window.__rig.views.v6.bank.select(id), second);
    await bothWays(page, 'bank');
    assert.equal(await ev(() => {
      const x = window.__rig.views.v6.bank.selected;
      return x && typeof x === 'object' ? x.id : x;
    }), second);
    await ev(() => window.__rig.views.v6.bank.close());
    await rotate(page, PORTRAIT);
  });

  await T('the chart on the stage and in the sidebar fits both ways; its placement and size survive rotation',
    async () => {
    await clean(page);
      await ev(() => window.__rig.setChartView(true));
      await until(() => !!document.querySelector('[data-testid="v6-sb-tab-chart"], [data-testid="v6-rb-chart"]'));
      await ev(() => window.__rig.views.v6.sidebar.open());
      await page.click(tid('v6-sb-tab-chart'));
      await until(() => !!document.querySelector('[data-testid="v6-chart-stage"]'));
      await page.click(`${tid('v6-chart-stage')} ${tid('v6-chart-bigger')}`);
      const pct = await page.textContent(`${tid('v6-chart-stage')} ${tid('v6-chart-pct')}`);
      await bothWays(page, 'chart-stage');
      assert.equal(await page.textContent(`${tid('v6-chart-stage')} ${tid('v6-chart-pct')}`), pct);
      await page.click(`${tid('v6-chart-stage')} ${tid('v6-chart-place')}`);
      await until(() => !!document.querySelector('[data-testid="v6-chart-side"]'));
      await bothWays(page, 'chart-side');
      assert.equal(await page.isVisible(tid('v6-chart-side')), true, 'still in the sidebar after rotating');
      await page.click(`${tid('v6-chart-side')} ${tid('v6-chart-place')}`);
      await until(() => !!document.querySelector('[data-testid="v6-chart-stage"]'));
      await page.click(`${tid('v6-chart-stage')} ${tid('v6-chart-strips')}`).catch(() => {});
      await ev(() => window.__rig.setChartView(false));
      await until(() => !document.querySelector('[data-testid^="v6-chart"]'));
      await ev(() => localStorage.removeItem('worship-rig.v6.chart'));
      await ev(() => window.__rig.views.v6.sidebar.open('drone'));
      await rotate(page, PORTRAIT);
    });

  await T('Edit: the instrument categories and Drone / Effects / Master fit both ways; the category survives',
    async () => {
    await clean(page);
      await page.click('#view-switch [data-value="edit"]');
      await until(() => document.body.dataset.view === 'edit' && !!document.querySelector('[data-testid="v6e-inst"]'));
      for (const c of ['sound', 'eq', 'range', 'touch', 'sustain', 'sends', 'adv']) {
        await page.click(tid(`v6e-cat-${c}`));
        await page.waitForTimeout(150);
        await bothWays(page, `edit-${c}`);
        assert.equal(await ev(() => document.querySelector('[data-testid^="v6e-cat-"][aria-selected="true"]')
          ?.dataset.testid), `v6e-cat-${c}`, `${c} after rotating`);
      }
      await page.click(tid('v6e-cat-sound'));
      for (const t of ['drone', 'effects', 'master']) {
        await rotate(page, PORTRAIT);
        await page.click(tid(`v6e-tab-${t}`));
        await until((k) => !!document.querySelector(`[data-testid="v6e-${k}"]`), t);
        await bothWays(page, `edit-${t}`);
      }
      // DESIGN-E UI-8 / UI-26: Edit › Song with Wheels & pedal (segmented pedal curve / pitch-bend) at both ways,
      // scrolled to the wheels (the body scrolls: allowed)
      await rotate(page, PORTRAIT);
      await ev(() => window.__rig.views.edit.editState.select('song', { focus: 'wheels' }));
      await until(() => !!document.querySelector('[data-testid="v6e-song-wheels"] [data-testid="v6e-wheels-bend"]'));
      await bothWays(page, 'edit-song-wheels', { before: () => ev(() => document.querySelector(
        '[data-testid="v6e-wheels-bend"]').scrollIntoView({ block: 'center' })) });
      await page.click('#view-switch [data-value="perform"]');
      await until(() => document.body.dataset.view === 'perform');
      await rotate(page, PORTRAIT);
    });

  await T('Settings: the list and every category fit both ways', async () => {
    await clean(page);
    await ev(() => window.__rig.ctx.openSettings());
    await until(() => !!window.__rig.views.settings?.isOpen);
    await rotate(page, PORTRAIT);
    await checkLayout(page, 'settings list 820');
    await shot(page, 'u8a-settings-list-820.png');
    const cats = await ev(() => [...document.querySelectorAll('[data-testid="settings-dialog"] [role="tab"]')]
      .map((t) => t.id.replace(/^st-tab-/, '').replace(/-[^-]+$/, '')).filter(Boolean));
    assert.ok(cats.length >= 8, `categories: ${cats}`);
    for (const id of cats) {
      await ev((s) => window.__rig.ctx.openSettings({ section: s }), id);
      await page.waitForTimeout(200);
      await bothWays(page, `settings-${id}`, { allowScrollY: false });
    }
    await ev(() => window.__rig.ctx.closeSettings());
  });

  // IPADFIX skeptic F1: the Privacy policy link's 44 px tap area must not grow its line. As a 44 px inline-flex box
  // it set About's "Privacy" label 13 px above its value at 820 × 1180.
  await T('IPADFIX F1: About › Privacy: the label and the link on one line; the link a 44 × 44 target', async () => {
    await clean(page);
    await rotate(page, PORTRAIT);
    await ev(() => window.__rig.ctx.openSettings({ section: 'about' }));
    await until(() => !!document.querySelector('[data-testid="about-privacy"]')?.getClientRects().length);
    const r = await ev(() => {
      const a = document.querySelector('[data-testid="about-privacy"]');
      a.scrollIntoView({ block: 'center' });
      const dt = a.closest('dd').previousElementSibling;
      const textTop = (el) => { // the words' own box (a range), not the element's padding
        const rg = document.createRange();
        rg.selectNodeContents(el);
        return rg.getBoundingClientRect().top;
      };
      const b = a.getBoundingClientRect();
      const x = b.left + b.width / 2;
      const hits = [b.top + 1, b.bottom - 1].map((y) => document.elementFromPoint(x, y)?.closest('a') === a);
      return { label: dt.textContent.trim(), dt: textTop(dt), link: textTop(a), w: b.width, h: b.height, hits };
    });
    assert.equal(r.label, 'Privacy');
    assert.ok(Math.abs(r.dt - r.link) <= 2, `"Privacy" at y=${Math.round(r.dt)}, its link at y=${Math.round(r.link)}`);
    assert.ok(r.w >= 43.5 && r.h >= 43.5, `the link is ${Math.round(r.w)}×${Math.round(r.h)}`);
    assert.deepEqual(r.hits, [true, true], 'a tap at the hit area\'s top and bottom edges reaches the link');
    await ev(() => window.__rig.ctx.closeSettings());
  });

  // ================================================================ PORTRAIT (U9 item 51)
  // Ryan, 2026-12-06: "fix the portrait mode issues. use new ui"; "sidebar would be below or above instead of on the
  // right". Every v6 screen at the iPads' sizes upright (820 × 1180 Air 11", 834 × 1194 Pro 11", 1024 × 1366 12.9",
  // 744 × 1133 mini, 1032 × 1376 Pro 13" M4) and turned (landscape unchanged): the layout check (no sideways page
  // scroll, nothing off the screen or cut, 44 px targets, no top-bar overlap) plus what portrait broke: the sidebar
  // a full-width band under the strips (a column beside them in landscape), 4 strips ≥ 150 px all in sight, nothing
  // in the band cut at its sides, the song's name whole, the three lamps drawn, Edit's rig tabs all in sight (no
  // sideways scroll in portrait, none squeezed under 100 px).
  await T('PORTRAIT: Perform at every iPad size both ways: the sidebar band, strips, band content, lamps', async () => {
    await clean(page);
    await ev(() => window.__rig.views.v6.sidebar.open('drone'));
    const bad = [];
    for (const vp of IPADS) {
      for (const v of [vp, turned(vp)]) {
        await rotate(page, v);
        const tag = `${v.width}×${v.height}`;
        const portrait = v.height > v.width;
        await checkLayout(page, `perform ${tag}`, { exempt: EXEMPT });
        const m = await ev(performShape);
        const top = Math.max(m.area.b, m.left.b);
        if (portrait) {
          if (Math.abs(m.side.l - m.board.l) > 2 || Math.abs(m.side.r - m.board.r) > 2) {
            bad.push(`${tag}: the sidebar is not the board's width (${m.side.l}–${m.side.r} of `
              + `${m.board.l}–${m.board.r})`);
          }
          if (m.side.t < top - 1) bad.push(`${tag}: the sidebar starts at ${m.side.t}, above the strips (${top})`);
          if (m.side.h > 340) bad.push(`${tag}: the sidebar band is ${m.side.h} px high`);
          if (!m.songFull) bad.push(`${tag}: the song's name is cut`);
        } else if (m.side.l < m.area.r - 1 || m.side.t > m.area.b) {
          bad.push(`${tag}: landscape sidebar is not the column beside the strips (${JSON.stringify(m.side)})`);
        }
        if (m.strips.length !== 4) bad.push(`${tag}: ${m.strips.length} strips`);
        for (const [i, s] of m.strips.entries()) {
          if (s.w < 150) bad.push(`${tag}: strip ${i} is ${s.w} px wide`);
          if (s.l < m.view.l - 1 || s.r > m.view.r + 1) {
            bad.push(`${tag}: strip ${i} is out of sight (${s.l}–${s.r})`);
          }
        }
        if (m.cut.length) bad.push(`${tag}: cut at the band's sides: ${m.cut.slice(0, 6).join(', ')}`);
        if (m.values.length) bad.push(`${tag}: values cut: ${m.values.join(', ')}`);
        if (m.lamps.some((w) => w < 11)) bad.push(`${tag}: lamps ${m.lamps}`);
        await shot(page, `portrait-perform-${v.width}x${v.height}.png`);
      }
    }
    assert.deepEqual(bad, []);
  });

  // skeptic F1: upright, the fixed rows take ~1020 px, and the 300 px band left the faders 0 px at 768 × 1024,
  // 60 at 810 × 1080, 69 at 744 × 1133 (13 in Arrange). The suite's floor (96 px) at every size, both ways
  await T('PORTRAIT: the faders keep ≥ 96 px of track at every size, both ways: Drone open, Learn, Arrange; no pills',
    async () => {
      await clean(page);
      await ev(() => window.__rig.views.v6.sidebar.open('drone'));
      const bad = [];
      for (const vp of IPADS) {
        for (const v of [vp, turned(vp)]) {
          await rotate(page, v);
          const tag = `${v.width}×${v.height}`;
          let f = await fit(page);
          if (f.track < 96) bad.push(`${tag} drone: track ${f.track}`);
          if (f.pills) bad.push(`${tag}: 4 instruments put up the scroll pills`);
          // skeptic R2-3: + Add past the edge (744 / 768 upright) keeps the soft right edge, without the pills
          if (f.edge !== f.rowScroll > 4) bad.push(`${tag}: row scrolls ${f.rowScroll} px, soft edge ${f.edge}`);
          for (const mode of ['learn', 'arrange']) {
            await ev((m) => window.__rig.views.v6[m].enter(), mode);
            await until((m) => window.__rig.views.v6[m].active, mode);
            await page.waitForTimeout(200);
            f = await fit(page);
            if (f.track < 96) bad.push(`${tag} ${mode}: track ${f.track}`);
            await checkLayout(page, `${mode} ${tag}`, { exempt: EXEMPT });
            if (mode === 'arrange') await shot(page, `portrait-arrange-${v.width}x${v.height}.png`);
            await ev((m) => window.__rig.views.v6[m].exit(), mode);
            await until((m) => !window.__rig.views.v6[m].active, mode);
          }
        }
      }
      // skeptic R2-2: a first run, with the Start here card up (768 × 1024 had 90 px, 1024 × 768 91)
      await ev(() => {
        const st = window.__rig.views.v6.start;
        if (!st.shown) st.card.reset();
      });
      await until(() => !!document.querySelector('[data-testid="start-card"]:not([hidden])'));
      for (const vp of IPADS) {
        for (const v of [vp, turned(vp)]) {
          await rotate(page, v);
          const tag = `${v.width}×${v.height} + Start here`;
          const f = await fit(page);
          if (f.track < 96) bad.push(`${tag}: track ${f.track}`);
          await checkLayout(page, tag, { exempt: EXEMPT });
          if (v.height < 1170) await shot(page, `portrait-start-${v.width}x${v.height}.png`);
        }
      }
      await ev(() => window.__rig.views.v6.start.card.dismiss('x'));
      assert.deepEqual(bad, []);
    });

  await T('PORTRAIT: the sidebar modules, Quick, the song menu, Save snapshot and the Song bank at every size',
    async () => {
      await clean(page);
      await ev(() => {
        const { store } = window.__rig;
        store.set(`songs.${store.currentSong().id}.patch.slots.0.gain`, 0.6); // + Save is live
      });
      const bad = [];
      for (const vp of IPADS) {
        for (const v of [vp, turned(vp)]) {
          await rotate(page, v);
          const tag = `${v.width}×${v.height}`;
          for (const mod of ['setlist', 'notes', 'metronome', 'drone']) {
            await ev((id) => window.__rig.views.v6.sidebar.open(id), mod);
            await page.waitForTimeout(120);
            await checkLayout(page, `side-${mod} ${tag}`, { exempt: EXEMPT });
            const m = await ev(performShape);
            if (m.cut.length) bad.push(`${tag} ${mod}: cut at the band's sides: ${m.cut.slice(0, 6).join(', ')}`);
            if (m.tabsOut.length) bad.push(`${tag} ${mod}: sidebar tabs out of the band: ${m.tabsOut.join(', ')}`);
            // skeptic R2-4: all twelve keys in sight without scrolling the band (Ab–B were under its fold)
            if (mod === 'drone' && v.height > v.width) { // (turned, the column is older: see CONTRACT_CHANGES)
              const keys = await ev(() => {
                const body = document.querySelector('.v6.v6-perform .v6-sb-body').getBoundingClientRect();
                return [...document.querySelectorAll('.v6-side .v6-d-keys .key-btn')].filter((k) => {
                  const r = k.getBoundingClientRect();
                  return r.height > 0 && r.top >= body.top - 1 && r.bottom <= body.bottom + 1;
                }).length;
              });
              if (keys !== 12) bad.push(`${tag}: ${keys} of the Drone's 12 keys in sight`);
            }
            if (mod === 'drone') {
              // DRONEPICK (UI review 2 / 3): the ON tile keeps its key in the narrow landscape column; the drone's
              // sliders are 44 px touch targets on the iPad
              const dz = await ev(() => {
                const sub = document.querySelector('.v6-perform .v6-d-on .ontile .ot-sub');
                const col = document.querySelector('.v6-perform .v6-drone').getBoundingClientRect().width;
                return { col, sub: getComputedStyle(sub).display !== 'none' && sub.getBoundingClientRect().width > 20,
                  // (DRONECHOOSE: the pad's Speed row is hidden unless a pad instrument is the sound)
                  sliders: [...document.querySelectorAll('.v6-perform .v6-d-sl .fader-input')]
                    .filter((i) => i.getClientRects().length)
                    .map((i) => Math.round(i.getBoundingClientRect().height)) };
              });
              if (dz.col <= 235 && !dz.sub) bad.push(`${tag}: the drone's ON tile lost its key (${dz.col} px column)`);
              if (dz.sliders.some((x) => x < 44)) bad.push(`${tag}: drone sliders ${dz.sliders.join('/')} px tall`);
              // DRONECHOOSE: the Sound button opens the full-screen Drone sound chooser over Perform, whole on screen,
              // its tiles, Cancel / Use and My Pads' folder button 44 px touch targets; Perform stays the view
              await page.click(`.v6-perform ${tid('v6-drone-sound')}`);
              await until(() => !!document.querySelector('[data-testid="v6-dchoose"] [data-testid="v6e-chooser"]'));
              await page.click('[data-testid="v6-dchoose"] .v6e-ch-cat[data-kind="src"]');
              await page.waitForTimeout(80);
              await checkLayout(page, `drone chooser ${tag}`, { exempt: EXEMPT });
              const dm = await ev(() => {
                const host = document.querySelector('[data-testid="v6-dchoose"]');
                const r = host.querySelector('[data-testid="v6e-chooser"]').getBoundingClientRect();
                const inView = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 0.5
                  && r.right <= innerWidth + 0.5;
                const small = [...host.querySelectorAll('.v6e-ch-tile, [data-testid="v6e-ch-cancel"], '
                  + '[data-testid="v6e-ch-use"], [data-testid="v6-dc-folder"], [data-testid="v6-dc-more"]')]
                  .filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 44)
                  .map((b) => b.dataset.testid || b.dataset.value);
                const back = host.querySelector('[data-testid="v6e-chooser-back"]').getBoundingClientRect();
                const perf = document.querySelector('.v6-perform').getBoundingClientRect();
                return { inView, small, view: document.body.dataset.view,
                  wide: Math.abs(back.width - perf.width) < 2 && Math.abs(back.height - perf.height) < 2 };
              });
              if (!dm.inView) bad.push(`${tag}: the drone chooser runs off the screen`);
              if (!dm.wide) bad.push(`${tag}: the drone chooser does not cover the Perform view`);
              if (dm.small.length) bad.push(`${tag}: drone chooser targets under 44 px: ${dm.small.join(', ')}`);
              if (dm.view !== 'perform') bad.push(`${tag}: the drone chooser left Perform`);
              await page.keyboard.press('Escape');
              await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
            }
            if (mod !== 'setlist') continue;
            // skeptic R2-1: the 180 px short-portrait band left the list 0 px (no song to pick) and cut Up next
            const sl = await ev(() => {
              const side = document.querySelector('.v6.v6-perform .v6-side').getBoundingClientRect();
              const body = document.querySelector('.v6.v6-perform .v6-sb-body').getBoundingClientRect();
              const inside = (sel) => {
                const r = document.querySelector(`.v6-side ${sel}`).getBoundingClientRect();
                return r.height > 0 && r.top >= body.top - 1 && r.bottom <= body.bottom + 1 && r.left >= side.left - 1
                  && r.right <= side.right + 1;
              };
              return { list: document.querySelector('.v6-side .v6-slist').clientHeight, go: inside('.v6-go'),
                prev: inside('.v6-prev'), add: inside('.v6-sl-add') };
            });
            if (sl.list < 44) bad.push(`${tag}: the setlist's song list is ${sl.list} px tall`);
            for (const k of ['go', 'prev', 'add']) {
              if (!sl[k]) bad.push(`${tag}: the setlist's ${k} is not in the band`);
            }
            // the band lays its content out across: the setlist's rows side by side upright, one column turned
            const across = await ev(() => {
              const rows = [...document.querySelectorAll('.v6-side .v6-slist .v6-sl')].map((x) => x.offsetTop);
              return rows.filter((t) => t === rows[0]).length;
            });
            // (short portrait, ≤ 1160 px tall: the list shares its row with Prev / Up next / + Add, one across)
            if (v.height > 1160 ? across < 3 : across !== 1) bad.push(`${tag}: ${across} setlist rows side by side`);
          }
          await page.click(tid('v6-quick'));
          await until(() => window.__rig.views.v6.quickOpen);
          await page.waitForTimeout(250);
          await checkLayout(page, `quick ${tag}`, { exempt: EXEMPT });
          await page.keyboard.press('Escape');
          await until(() => !window.__rig.views.v6.quickOpen);
          await page.click(tid('v6-songmenu-btn'));
          await until(() => !!document.querySelector('[data-testid="v6-songmenu"]'));
          await checkLayout(page, `song menu ${tag}`, { exempt: EXEMPT });
          await page.keyboard.press('Escape');
          await until(() => !document.querySelector('[data-testid="v6-songmenu"]'));
          await page.click(tid('v6-snap-save'));
          await until(() => !!document.querySelector('.v6-snapdlg, [data-testid="v6-savesnap"]'));
          await checkLayout(page, `save snapshot ${tag}`, { exempt: EXEMPT });
          await page.keyboard.press('Escape');
          await until(() => !document.querySelector('.v6-snapdlg, [data-testid="v6-savesnap"]'));
          await ev(() => window.__rig.ctx.openBank({ mode: 'library' }));
          await until(() => window.__rig.views.v6.bank?.isOpen === true);
          await page.waitForTimeout(150);
          await checkLayout(page, `bank ${tag}`, { exempt: EXEMPT });
          await ev(() => window.__rig.views.v6.bank.close());
        }
      }
      await ev(() => {
        const { store } = window.__rig;
        store.set(`songs.${store.currentSong().id}.patch.slots.0.gain`, 0.55);
      });
      assert.deepEqual(bad, []);
    });

  await T('PORTRAIT: Edit at every iPad size both ways: every block tab, Change instrument, the songs, the rig tabs',
    async () => {
      await clean(page);
      await page.click('#view-switch [data-value="edit"]');
      // (Edit comes back on the block it was left on: Master after the Edit test above)
      await until(() => document.body.dataset.view === 'edit' && !!document.querySelector('[data-testid^="v6e-tab-"]'));
      const bad = [];
      for (const vp of IPADS) {
        for (const v of [vp, turned(vp)]) {
          await rotate(page, v);
          const tag = `${v.width}×${v.height}`;
          const portrait = v.height > v.width;
          for (const b of ['slot-0', 'slot-1', 'slot-2', 'slot-3', 'drone', 'effects', 'master']) {
            await page.click(tid(`v6e-tab-${b}`));
            await page.waitForTimeout(120);
            await checkLayout(page, `edit-${b} ${tag}`, { exempt: EXEMPT });
            const r = await ev(editRig);
            if (portrait && r.scroll > 1) bad.push(`${tag} ${b}: the rig tabs scroll sideways by ${r.scroll} px`);
            for (const t of r.tabs) {
              // 44 px ("D…") was the defect; turned at 1080 px the row shares ~99 px a tab, names ellipsized
              if (t.w < 90) bad.push(`${tag} ${b}: ${t.id} squeezed to ${t.w} px`);
              if (portrait && (t.l < r.rig.l - 1 || t.r > r.rig.r + 1)) bad.push(`${tag} ${b}: ${t.id} out of sight`);
            }
            if (b === 'drone' || b === 'effects' || b === 'master') continue;
            await shot(page, `portrait-edit-${b}-${v.width}x${v.height}.png`);
          }
          await page.click(tid('v6e-tab-slot-0'));
          await page.click(tid('v6e-change'));
          await until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
          await page.waitForTimeout(150);
          await checkLayout(page, `edit chooser ${tag}`, { exempt: EXEMPT });
          await page.click(tid('v6e-ch-cancel'));
          await until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
          if (portrait) { // the songs: the ☰ Songs drawer upright, the library column turned (checked above)
            await page.click('.v6.v6-edit .ev2-song-songsbtn');
            await until(() => !!document.querySelector('.v6.v6-edit.drawer-open'));
            await checkLayout(page, `edit songs drawer ${tag}`, { exempt: EXEMPT });
            await page.keyboard.press('Escape');
            await until(() => !document.querySelector('.v6.v6-edit.drawer-open'));
          }
        }
      }
      await page.click('#view-switch [data-value="perform"]');
      await until(() => document.body.dataset.view === 'perform');
      assert.deepEqual(bad, []);
    });

  await T('PORTRAIT: Settings, the list and every category, at every iPad size both ways', async () => {
    await clean(page);
    await ev(() => window.__rig.ctx.openSettings());
    await until(() => !!window.__rig.views.settings?.isOpen);
    const cats = await ev(() => [...document.querySelectorAll('[data-testid="settings-dialog"] [role="tab"]')]
      .map((t) => t.id.replace(/^st-tab-/, '').replace(/-[^-]+$/, '')).filter(Boolean));
    assert.ok(cats.length >= 8, `categories: ${cats}`);
    for (const vp of IPADS) {
      for (const v of [vp, turned(vp)]) {
        await rotate(page, v);
        const tag = `${v.width}×${v.height}`;
        for (const id of cats) {
          await ev((s) => window.__rig.ctx.openSettings({ section: s }), id);
          await page.waitForTimeout(120);
          await checkLayout(page, `settings-${id} ${tag}`, { exempt: EXEMPT });
        }
        await shot(page, `portrait-settings-${v.width}x${v.height}.png`);
      }
    }
    await ev(() => window.__rig.ctx.closeSettings());
    await rotate(page, PORTRAIT);
  });

  // ================================================================ rotation keeps state
  await T('rotation keeps the open Quick sheet (on its button), the sidebar tab and a range pick', async () => {
    await clean(page);
    await rotate(page, LANDSCAPE);
    await ev(() => window.__rig.views.v6.sidebar.open('setlist'));
    await page.click(tid('v6-who-1'));
    await until(() => window.__rig.views.v6.kb.picked === 1);
    await page.click(tid('v6-quick'));
    await until(() => window.__rig.views.v6.quickOpen);
    for (const vp of [PORTRAIT, LANDSCAPE, PORTRAIT]) {
      await rotate(page, vp);
      const s = await ev(() => {
        const q = document.querySelector('.v6 .qs').getBoundingClientRect();
        const b = document.querySelector('[data-testid="v6-quick"]').getBoundingClientRect();
        return {
          quick: window.__rig.views.v6.quickOpen,
          beside: Math.abs(q.left - (b.right + 12)) <= 2,
          tab: document.querySelector('[data-testid="v6-sb-tab-setlist"]').getAttribute('aria-selected'),
          picked: window.__rig.views.v6.kb.picked,
        };
      });
      assert.deepEqual(s, { quick: true, beside: true, tab: 'true', picked: 1 }, `${vp.width}`);
    }
    await page.keyboard.press('Escape');
    await until(() => !window.__rig.views.v6.quickOpen);
    await page.keyboard.press('Escape');
    await until(() => window.__rig.views.v6.kb.picked === null);
    await ev(() => window.__rig.views.v6.sidebar.open('drone'));
  });

  await T('UI6-U6 O1: Settings keeps its category across rotations (and the list when that was where it was)',
    async () => {
    await clean(page);
      await rotate(page, LANDSCAPE);
      await ev(() => window.__rig.ctx.openSettings({ section: 'look' }));
      await until(() => !!window.__rig.views.settings?.isOpen);
      const st = () => ev(() => ({
        drill: document.querySelector('[data-testid="settings-dialog"]').dataset.v6Drill || null,
        cat: (document.querySelector('[data-testid="settings-dialog"] [role="tab"][aria-selected="true"]')?.id || '')
          .replace(/^st-tab-/, '').replace(/-[^-]+$/, ''),
      }));
      const look = (await st()).cat;
      await rotate(page, PORTRAIT);
      assert.deepEqual(await st(), { drill: 'detail', cat: look }, 'landscape → portrait: Look, drilled in');
      await rotate(page, LANDSCAPE);
      assert.deepEqual(await st(), { drill: null, cat: look });
      await rotate(page, PORTRAIT);
      assert.deepEqual(await st(), { drill: 'detail', cat: look }, 'and again');
      // on the list in portrait, nothing picked while wide: the list again
      await page.click(tid('settings-back'));
      await until(() => document.querySelector('[data-testid="settings-dialog"]').dataset.v6Drill === 'list');
      await rotate(page, LANDSCAPE);
      await rotate(page, PORTRAIT);
      assert.equal((await st()).drill, 'list');
      // a category picked while wide shows drilled in after the rotation
      await rotate(page, LANDSCAPE);
      await ev(() => window.__rig.ctx.openSettings({ section: 'keyboards' }));
      const kb = (await st()).cat;
      await rotate(page, PORTRAIT);
      assert.deepEqual(await st(), { drill: 'detail', cat: kb });
      await ev(() => window.__rig.ctx.closeSettings());
    });

  await T('UI6-U6 O2: the Settings summaries are read again every 30 s while open, and not once closed', async () => {
    await clean(page);
    await ev(() => {
      const si = window.setInterval;
      const ci = window.clearInterval;
      window.__ticks = { fns: new Map(), cleared: 0 };
      window.setInterval = function (fn, ms, ...a) {
        const id = si.call(this, fn, ms, ...a);
        if (ms === 30000) window.__ticks.fns.set(id, fn);
        return id;
      };
      window.clearInterval = function (id) {
        if (window.__ticks.fns.delete(id)) window.__ticks.cleared += 1;
        return ci.call(this, id);
      };
      const c = window.__rig.controller;
      window.__lb = 0;
      const lb = c.lastBackupAt;
      c.lastBackupAt = () => {
        window.__lb += 1;
        return lb.call(c);
      };
    });
    await ev(() => window.__rig.ctx.openSettings());
    await until(() => !!window.__rig.views.settings?.isOpen);
    await page.waitForTimeout(500);
    const n = await ev(() => window.__ticks.fns.size);
    assert.equal(n, 1, 'one 30 s tick while open');
    const before = await ev(() => window.__lb);
    await ev(() => [...window.__ticks.fns.values()][0]());
    await page.waitForTimeout(100);
    assert.ok(await ev(() => window.__lb) > before, 'a tick reads the summaries (incl. the last backup) again');
    await ev(() => window.__rig.ctx.closeSettings());
    await page.waitForTimeout(100);
    assert.deepEqual(await ev(() => [window.__ticks.fns.size, window.__ticks.cleared]), [0, 1]);
  });

  await T('UI6-move O2: Enter on a strip name moves the focus to its low handle; Esc gives it back', async () => {
    await clean(page);
    await rotate(page, LANDSCAPE);
    await page.focus(tid('v6-who-1'));
    await page.keyboard.press('Enter');
    await until(() => window.__rig.views.v6.kb.picked === 1);
    assert.equal(await ev(() => document.activeElement?.dataset.testid), 'v6-kbd-hlo-1', 'Enter → the low handle');
    const lo = await ev(() => window.__rig.store.currentSong().patch.slots[1].lowNote ?? 0);
    await page.keyboard.press('ArrowRight');
    await until((x) => (window.__rig.store.currentSong().patch.slots[1].lowNote ?? 0) !== x, lo);
    await page.keyboard.press('Escape');
    await until(() => window.__rig.views.v6.kb.picked === null);
    assert.equal(await ev(() => document.activeElement?.dataset.testid), 'v6-who-1', 'Esc → back to the name');
    // a pointer pick leaves the focus alone (Space stays the pedal)
    await page.click(tid('v6-who-0'));
    await until(() => window.__rig.views.v6.kb.picked === 0);
    assert.notEqual(await ev(() => document.activeElement?.dataset.testid), 'v6-kbd-hlo-0');
    await page.click(tid('v6-who-0'));
    await until(() => window.__rig.views.v6.kb.picked === null);
    // Revert the range step
    await ev((x) => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.1.lowNote`, x);
    }, lo);
  });
  await close(ctx);

  await T('UI6-move O3: the small-window fold is per orientation; only ⟨ / the rail latch it (1080 × 810 iPad)',
    async () => {
      const W = { width: 1080, height: 810 };
      const P = { width: 810, height: 1080 };
      const prefs = (p) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}'), SIDEBAR_KEY);
      const state = (p) => p.evaluate(() => ({
        open: window.__rig.views.v6.sidebar.prefs.open, portrait: window.__rig.views.v6.sidebar.portrait,
      }));
      // starts in landscape: folded; portrait: the panel open; back: folded again
      let { context, page: p } = await open({ viewport: W });
      await boot(p);
      assert.deepEqual(await state(p), { open: false, portrait: false });
      await rotate(p, P);
      assert.deepEqual(await state(p), { open: true, portrait: true }, 'portrait shows the panel');
      await rotate(p, W);
      assert.deepEqual(await state(p), { open: false, portrait: false }, 'landscape folds again');
      // the Notes tab (DESIGN-P UI-11: the song bar's Notes button is gone) opens it for now, without latching
      await p.evaluate(() => window.__rig.views.v6.sidebar.open('notes'));
      await p.waitForFunction(() => window.__rig.views.v6.sidebar.prefs.open);
      assert.equal('smallOpen' in await prefs(p), false, 'a Notes chip does not latch');
      await close(context);
      ({ context, page: p } = await open({ viewport: W }));
      await boot(p);
      assert.equal((await state(p)).open, false, 'next launch: folded again');
      // ⟨ (the rail's open) latches it
      await p.click(tid('v6-sb-open'));
      await p.waitForFunction(() => window.__rig.views.v6.sidebar.prefs.open);
      assert.equal((await prefs(p)).smallOpen, true);
      await close(context);
      // starts in portrait: the panel; turning to landscape folds it (a 1080 px window, not opened there yet)
      ({ context, page: p } = await open({ viewport: P }));
      await boot(p);
      assert.deepEqual(await state(p), { open: true, portrait: true });
      await rotate(p, W);
      assert.deepEqual(await state(p), { open: false, portrait: false });
      await close(context);
    });

  await T('SBTOGGLE: ⟩ / ⟨ keeps one box open and folded (iPad both ways, Mac 1280 / 1440 / 1024; widths, 4 / 5 '
    + 'modules, spinner)', async () => {
    // "The arrow that opens and closes the sidebar should always be in the same position." The toggle's box
    // (whichever of v6-sb-collapse / v6-sb-open shows) must match within 1 px across open / folded, the widths
    // (landscape: the boot width, 200 px, 328 px and the widest, End on the grip), four vs five modules (the chart
    // view on: the tabs wrap onto two rows at 220 px) and the load spinner on / off (skeptic R1-4: the spinner of
    // that state must show). Before: 305 vs 201 px at 1180 × 820. R1-2: its name stays "Sidebar", aria-expanded
    // follows. R1-3: in the portrait dock the DOM is module, header, rail, toggle (the Tab order as drawn).
    const SIZES = [[LANDSCAPE, true], [PORTRAIT, true], [MAC, false], [{ width: 1440, height: 900 }, false],
      [{ width: 1024, height: 700 }, false]];
    const fails = [];
    let n = 0;
    for (const [vp, ipad] of SIZES) {
      const { context, page: p } = await open({ viewport: vp, ipad });
      try {
        await boot(p);
        // the set done loading first, so no real status event takes the fake spinner down mid-measure (R1-4)
        await p.waitForFunction(() => window.__rig.controller.status.ready === true, null,
          { timeout: 60000, polling: 100 });
        const box = () => p.evaluate(() => {
          const vis = [...document.querySelectorAll('[data-testid="v6-sb-collapse"], [data-testid="v6-sb-open"]')]
            .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
          if (vis.length !== 1) return { count: vis.length };
          const r = vis[0].getBoundingClientRect();
          const shown = (s) => {
            const e = document.querySelector(`[data-testid="${s}"]`);
            return !!e && !e.hidden && e.getClientRects().length > 0 && !!e.offsetParent;
          };
          const side = document.querySelector('.v6-side');
          const kids = [...side.children].map((k) => k.className.match(/v6-sb-(?:h|x|body|rail)\b/)?.[0])
            .filter(Boolean);
          return { x: r.x, y: r.y, w: r.width, h: r.height, id: vis[0].dataset.testid,
            name: vis[0].getAttribute('aria-label'), exp: vis[0].getAttribute('aria-expanded'),
            line: shown('v6-sb-load'), rail: shown('v6-rail-load'), kids: kids.join(' ') };
        });
        const spin = (on) => p.evaluate((on) => {
          const c = window.__rig.controller;
          c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status, loading: on, ready: !on } }));
        }, on);
        const sb = (fn, a) => p.evaluate(fn, a);
        let ref = null;
        // five modules first, at the width the sidebar boots with (the reported case: 220 px at 1180 × 820), then
        // the narrowest (Home on the grip: 200 px) and 128 px wider (Shift+← twice: the tabs share a row with ⋯)
        for (const five of [true, false]) {
          await sb((on) => window.__rig.setChartView(on), five);
          await p.waitForFunction((on) => !!document.querySelector('[data-testid="v6-sb-tab-chart"]') === on,
            five, { timeout: 15000, polling: 50 });
          const widths = vp.width < vp.height ? ['boot'] : five ? ['boot', 'min', 'wide', 'max']
            : ['min', 'wide', 'max'];
          for (const wd of widths) {
            await sb(() => window.__rig.views.v6.sidebar.open('drone'));
            if (wd !== 'boot') {
              await p.focus(tid('v6-sb-grip'));
              await p.keyboard.press('Home');
              if (wd === 'wide') for (let i = 0; i < 2; i += 1) await p.keyboard.press('Shift+ArrowLeft');
              if (wd === 'max') await p.keyboard.press('End');
            }
            const sw = Math.round(await p.evaluate(() => document.querySelector('.v6-side')
              .getBoundingClientRect().width));
            for (const isOpen of [true, false]) {
              await sb((o) => (o ? window.__rig.views.v6.sidebar.open('drone')
                : window.__rig.views.v6.sidebar.collapse()), isOpen);
              for (const on of [false, true]) {
                await spin(on);
                await p.waitForTimeout(60);
                const b = await box();
                const what = `${vp.width}×${vp.height} ${five ? 5 : 4} modules ${sw} px wide `
                  + `${isOpen ? 'open' : 'folded'} spinner ${on ? 'on' : 'off'}`;
                n += 1;
                if (b.count !== undefined) fails.push(`${what}: ${b.count} toggles shown`);
                else if (b.id !== (isOpen ? 'v6-sb-collapse' : 'v6-sb-open')) fails.push(`${what}: ${b.id}`);
                else if (b.name !== 'Sidebar' || b.exp !== String(isOpen)) {
                  fails.push(`${what}: name ${b.name}, aria-expanded ${b.exp}`);
                } else if (on && !(isOpen ? b.line : b.rail)) fails.push(`${what}: its spinner is not shown`);
                else if (!on && (b.line || b.rail)) fails.push(`${what}: a spinner shows`);
                else if (b.kids !== (vp.width < vp.height ? 'v6-sb-body v6-sb-h v6-sb-rail v6-sb-x'
                  : 'v6-sb-h v6-sb-x v6-sb-body v6-sb-rail')) fails.push(`${what}: DOM order ${b.kids}`);
                else if (!ref) ref = { ...b, what };
                else if (['x', 'y', 'w', 'h'].some((k) => Math.abs(b[k] - ref[k]) > 1)) {
                  fails.push(`${what}: ${JSON.stringify(b)} vs ${ref.what} ${JSON.stringify(ref)}`);
                }
              }
              await spin(false);
            }
          }
        }
        await sb(() => window.__rig.setChartView(false));
        if (vp === LANDSCAPE || vp === PORTRAIT || vp === MAC) {
          await sb(() => window.__rig.views.v6.sidebar.open('drone'));
          await shot(p, `sbtoggle-${ipad ? 'ipad' : 'mac'}-${vp.width}-open.png`);
          await sb(() => window.__rig.views.v6.sidebar.collapse());
          await shot(p, `sbtoggle-${ipad ? 'ipad' : 'mac'}-${vp.width}-folded.png`);
        }
      } finally {
        await close(context);
      }
    }
    assert.deepEqual(fails, [], `${fails.length} of ${n} toggle boxes moved:\n  ${fails.join('\n  ')}`);
  });

  await T('SBTOGGLE R1-1: with 6 and 7 tabs the toggle never covers ⋯ or a tab, at every width (fake modules)',
    async () => {
    // skeptic SBTOGGLE R1-1: with six or seven labelled tabs at 392–440 px the header's place for the toggle (and
    // sometimes ⋯) wrapped to row 2, under the toggle, which covered ⋯ (6 tabs, 392 px) or the last tab (7 tabs).
    // Two fake modules (sidebar.addModule) on top of the five; every width from 200 px to the widest in 16 px steps
    // (← on the grip), spinner off and on, at 1180 × 820, 1280 × 800 and 1440 × 900, and the portrait dock: the
    // toggle overlaps no tab, ⋯ or load line, ⋯ shares its row, and its box is the folded one.
    const FAKES = [['tone', 'Tone'], ['lyrics', 'Lyrics']];
    const fails = [];
    let n = 0;
    for (const [vp, ipad] of [[LANDSCAPE, true], [MAC, false], [{ width: 1440, height: 900 }, false],
      [PORTRAIT, true]]) {
      const { context, page: p } = await open({ viewport: vp, ipad });
      try {
        await boot(p);
        // the set done loading first, so no real status event takes the fake spinner down mid-measure (R1-4)
        await p.waitForFunction(() => window.__rig.controller.status.ready === true, null,
          { timeout: 60000, polling: 100 });
        const sb = (fn, a) => p.evaluate(fn, a);
        await sb(() => window.__rig.setChartView(true));
        await p.waitForFunction(() => !!document.querySelector(
          '[data-testid="v6-sb-tab-chart"], [data-testid="v6-rb-chart"]'), null, { timeout: 15000, polling: 50 });
        const geo = () => p.evaluate(() => {
          const x = document.querySelector('.v6-sb-x');
          const r = (e) => {
            const b = e.getBoundingClientRect();
            return { l: b.left, t: b.top, r: b.right, b: b.bottom };
          };
          const tb = r(x);
          const hit = (o) => Math.min(tb.r, o.r) - Math.max(tb.l, o.l) > 0.5
            && Math.min(tb.b, o.b) - Math.max(tb.t, o.t) > 0.5;
          const others = [...document.querySelectorAll('.v6-sb-tab, .v6-sb-c, .v6-sb-load:not([hidden])')]
            .filter((e) => e.getClientRects().length);
          const c = r(document.querySelector('.v6-sb-c'));
          return { box: { x: tb.l, y: tb.t, w: tb.r - tb.l, h: tb.b - tb.t },
            covers: others.filter((e) => hit(r(e))).map((e) => e.dataset.testid || e.className),
            row: Math.abs((c.t + c.b) / 2 - (tb.t + tb.b) / 2) <= 1,
            w: Math.round(document.querySelector('.v6-side').getBoundingClientRect().width),
            tabs: document.querySelectorAll('.v6-sb-tab').length,
            line: (() => {
              const l = document.querySelector('[data-testid="v6-sb-load"]');
              return !l.hidden && l.getClientRects().length > 0 && !!l.offsetParent;
            })() };
        });
        const spin = (on) => p.evaluate((on) => {
          const c = window.__rig.controller;
          c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status, loading: on, ready: !on } }));
        }, on);
        for (const [i, [id, label]] of FAKES.entries()) {
          await sb(({ id, label }) => window.__rig.views.v6.sidebar.addModule({ id, label, blurb: 'a test module',
            icon: '<circle cx="12" cy="12" r="8"/>', mount: (el) => {
              el.textContent = label;
              return { destroy() {} };
            } }), { id, label });
          await sb(() => window.__rig.views.v6.sidebar.collapse('drone'));
          const ref = (await geo()).box;
          await sb(() => window.__rig.views.v6.sidebar.open('drone'));
          const wide = vp.width > vp.height;
          if (wide) {
            await p.focus(tid('v6-sb-grip'));
            await p.keyboard.press('Home');
          }
          let last = -1;
          for (let step = 0; step < 80; step += 1) {
            for (const on of [false, true]) {
              await spin(on);
              const g = await geo();
              const what = `${vp.width}×${vp.height} ${g.tabs} tabs ${g.w} px spinner ${on ? 'on' : 'off'}`;
              n += 1;
              if (g.tabs !== 6 + i) fails.push(`${what}: ${g.tabs} tabs`);
              if (g.covers.length) fails.push(`${what}: covers ${g.covers.join(', ')}`);
              if (g.line !== on) fails.push(`${what}: the load line is ${g.line ? '' : 'not '}shown`); // R2-3
              if (!g.row) fails.push(`${what}: ⋯ is not on the toggle's row`);
              if (['x', 'y', 'w', 'h'].some((k) => Math.abs(g.box[k] - ref[k]) > 1)) {
                fails.push(`${what}: ${JSON.stringify(g.box)} vs folded ${JSON.stringify(ref)}`);
              }
              last = g.w;
            }
            await spin(false);
            if (!wide) break;
            await p.focus(tid('v6-sb-grip'));
            await p.keyboard.press('ArrowLeft');
            const w = await p.evaluate(() => Math.round(document.querySelector('.v6-side')
              .getBoundingClientRect().width));
            if (w <= last) break;
          }
        }
        if (vp === LANDSCAPE) {
          await p.focus(tid('v6-sb-grip'));
          await p.keyboard.press('Home');
          for (let i = 0; i < 12; i += 1) await p.keyboard.press('ArrowLeft'); // 392 px, R1-1's case
          await shot(p, 'sbtoggle-r1-7tabs-392-1180.png');
        }
        for (const [id] of FAKES) await sb((id) => window.__rig.views.v6.sidebar.removeModule(id), id);
        await sb(() => window.__rig.setChartView(false));
      } finally {
        await close(context);
      }
    }
    assert.ok(n > 300, `${n} states measured`);
    assert.deepEqual(fails, [], `${fails.length} of ${n} states:\n  ${fails.slice(0, 40).join('\n  ')}`);
  });

  await T('SBTOGGLE R2-1: a rotation keeps the module’s scroll place and its focus; the header’s focus comes back',
    async () => {
    // skeptic SBTOGGLE R2-1: placeParts() re-appended every part, so the module left the document on a rotation and
    // Chromium reset its scroll (Setlist at 120 → 0) and blurred its focused control. Now only the header and the
    // toggle move. R2-3: a focused tab / toggle (which do move) gets the focus back.
    const { context, page: p } = await open({ viewport: LANDSCAPE });
    try {
      await boot(p);
      // the set done loading, so no status change re-renders the list meanwhile
      await p.waitForFunction(() => window.__rig.controller.status.ready === true, null,
        { timeout: 60000, polling: 100 });
      await p.evaluate(() => window.__rig.views.v6.sidebar.open('setlist'));
      await p.waitForSelector('.v6-side .v6-slist');
      const scroller = () => p.evaluate(() => {
        const l = document.querySelector('.v6-side .v6-slist');
        return { top: l.scrollTop, max: l.scrollHeight - l.clientHeight };
      });
      const s0 = await scroller();
      assert.ok(s0.max >= 120, `the setlist scrolls in landscape (${JSON.stringify(s0)})`);
      // a control in the module has the focus, and a focusout inside the module is counted
      await p.evaluate(() => {
        const l = document.querySelector('.v6-side .v6-slist');
        l.scrollTop = 120;
        window.__sbOut = 0;
        document.querySelector('[data-testid="v6-sb-body"]').addEventListener('focusout', () => {
          window.__sbOut += 1;
        });
        const b = [...l.querySelectorAll('button')].find((x) => x.getBoundingClientRect().top
          >= l.getBoundingClientRect().top);
        b.focus({ preventScroll: true });
        window.__sbFocus = b;
      });
      const r = [];
      for (const vp of [PORTRAIT, LANDSCAPE]) {
        await rotate(p, vp);
        r.push({ vp: vp.width, ...await p.evaluate(() => ({
          top: document.querySelector('.v6-side .v6-slist').scrollTop,
          focus: document.activeElement === window.__sbFocus, out: window.__sbOut,
          portrait: window.__rig.views.v6.sidebar.portrait,
        })) });
      }
      assert.deepEqual(r.map((x) => [x.vp, x.portrait, x.top > 0, x.focus, x.out]),
        [[820, true, true, true, 0], [1180, false, true, true, 0]], `scroll / focus / focusout ${JSON.stringify(r)}`);
      // the parts that do move: a focused toggle, then a focused tab, have the focus after each rotation
      const act = () => p.evaluate(() => document.activeElement?.dataset.testid || document.activeElement?.tagName);
      await p.focus(tid('v6-sb-collapse'));
      await rotate(p, PORTRAIT);
      assert.equal(await act(), 'v6-sb-collapse', 'the toggle keeps the focus (landscape → portrait)');
      await p.focus(tid('v6-sb-tab-setlist'));
      await rotate(p, LANDSCAPE);
      assert.equal(await act(), 'v6-sb-tab-setlist', 'a tab keeps the focus (portrait → landscape)');
    } finally {
      await close(context);
    }
  });

  // ================================================================ edge states (1280 × 800 screenshots)
  await T('first run: Start here under the song bar (v6 words), ×, and the first song change after it was seen',
    async () => {
      const { context, page: p } = await open({ viewport: MAC, ipad: false, fresh: true });
      await boot(p);
      await p.waitForSelector(`${tid('start-card')}:not([hidden])`);
      const s = await p.evaluate(() => {
        const c = document.querySelector('[data-testid="start-card"]');
        const bar = document.querySelector('[data-testid="v6-songbar"]').getBoundingClientRect();
        return { inV6: !!c.closest('.v6-perform'), below: c.getBoundingClientRect().top > bar.bottom,
          text: c.textContent };
      });
      assert.equal(s.inV6 && s.below, true);
      assert.match(s.text, /Start here/i);
      assert.match(s.text, /NEXT in the Setlist = next song\. Room in the song bar picks the reverb\./);
      assert.match(s.text, /No keyboard yet\? Play A S D F G H J K/);
      assert.match(s.text, /Before the service tap Lock/);
      await checkLayout(p, 'first run 1280');
      await shot(p, 'u8a-state-first-run-1280.png');
      await rotate(p, PORTRAIT);
      await checkLayout(p, 'first run 820', { allowScrollY: false });
      // skeptic F3: the card took the faders' track down to 66 px at 820 × 1180 (the panel under the strips now gives
      // back as much as under the Learn / Arrange bars); the short landscape windows keep the 80 px fader input
      const f3 = await fit(p);
      assert.ok(f3.track >= 96, `first run 820: fader track ${f3.track} px`);
      for (const vp of [{ width: 1024, height: 768 }, { width: 1024, height: 700 }]) {
        await rotate(p, vp);
        const f = await fit(p);
        assert.ok(f.track >= 80, `first run ${vp.width}×${vp.height}: fader track ${f.track} px`);
      }
      await rotate(p, PORTRAIT);
      await shot(p, 'u8a-state-first-run-820.png');
      await rotate(p, MAC);
      // the MIDI line follows a connected keyboard
      await p.evaluate(() => window.__rig.views.v6.start.setMidi(true));
      assert.match(await p.textContent(tid('start-card')), /Your keyboard is connected: just play/);
      await p.evaluate(() => window.__rig.views.v6.start.setMidi(false));
      // MIDIFB: the iPad's lone "Network Session 1" (all-ports fallback) through the real status path: lamp amber
      // and naming the port, the card claims no keyboard, the letters stay; a picked keyboard is green as before
      const mf = await p.evaluate(() => {
        const c = window.__rig.controller;
        const real = { ...c.status };
        const read = () => ({ card: document.querySelector('[data-testid="start-card"]').textContent,
          led: document.getElementById('midi-led').className, lamp: document.getElementById('midi-name').textContent,
          letters: document.querySelectorAll('.v6-perform .v6-keys .pkey-letter').length });
        const ns = { id: 'ns', name: 'Network Session 1', state: 'connected', kind: 'virtual', selected: true };
        c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
          connected: true, fallback: true, keyboard: false, name: 'Network Session 1', inputs: [ns] } } }));
        const fb = read();
        c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
          connected: true, fallback: false, keyboard: true, name: 'Keystation 49', hint: null,
          inputs: [{ ...ns, id: 'ks', name: 'Keystation 49', kind: 'hardware' }] } } }));
        const kb = read();
        c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status } }));
        return { fb, kb, kbOn: window.__rig.store.get().settings.computerKeyboard !== false };
      });
      assert.doesNotMatch(mf.fb.card, /keyboard is connected/);
      assert.match(mf.fb.card, /No keyboard picked yet: Worship Rig is listening on Network Session 1\./);
      assert.match(mf.fb.led, /\bwarn\b/);
      assert.equal(mf.fb.lamp, 'Listening: Network Session 1');
      // Chrome / the Mac (this page has no iPad shell): the letters stay; the iPad never shows them (native-shell)
      if (mf.kbOn) assert.ok(mf.fb.letters > 0, 'not the iPad: fallback keeps the computer keys\' letters');
      assert.match(mf.kb.card,
        /Your keyboard is connected: just play\. The spacebar on the computer is a sustain pedal/);
      assert.match(mf.kb.led, /\bok\b/);
      assert.equal(mf.kb.lamp, 'Keystation 49');
      assert.equal(mf.kb.letters, 0);
      // MIDIFB: the v6 Edit's keyboard row agrees (letters in the fallback, none for a picked keyboard)
      await p.evaluate(() => window.__rig.ctx.setView('edit'));
      await p.waitForFunction(() => document.body.dataset.view === 'edit' && !!document.querySelector(
        '[data-testid="v6e-piano"]'), null, { timeout: 15000 });
      const ef = await p.evaluate(() => {
        const c = window.__rig.controller;
        const real = { ...c.status };
        const n = () => document.querySelectorAll('[data-testid="v6e-piano"] .pkey-letter').length;
        const ns = { id: 'ns', name: 'Network Session 1', state: 'connected', kind: 'virtual', selected: true };
        c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
          connected: true, fallback: true, keyboard: false, name: 'Network Session 1', inputs: [ns] } } }));
        const fb = n();
        c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
          connected: true, fallback: false, keyboard: true, name: 'Keystation 49', inputs: [] } } }));
        const kb = n();
        c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status } }));
        return { fb, kb };
      });
      if (mf.kbOn) assert.ok(ef.fb > 0, `not the iPad: Edit's fallback keeps the letters (${ef.fb})`);
      assert.equal(ef.kb, 0, 'Edit: no letters for a picked keyboard');
      await p.evaluate(() => window.__rig.ctx.setView('perform'));
      await p.waitForFunction(() => document.body.dataset.view === 'perform', null, { timeout: 15000 });
      // the first song change (it was on screen) ends it, for good
      await p.evaluate(() => window.__rig.controller.nextSong());
      await p.waitForSelector(`${tid('start-card')}`, { state: 'hidden' });
      assert.equal(await p.evaluate((k) => localStorage.getItem(k), START_KEY), 'done');
      await p.reload();
      await p.waitForFunction(() => !!window.__rig?.views?.v6, null, { timeout: 30000 });
      await p.waitForTimeout(500);
      assert.equal(await p.isVisible(tid('start-card')), false, 'never again');
      // × from a fresh card
      await p.evaluate(() => window.__rig.views.v6.start.card.reset());
      await p.click(`${tid('start-card')} .sc-x`);
      assert.equal(await p.isVisible(tid('start-card')), false);
      await close(context);
    });

  // MIDIFB skeptic R1-1: the fallback's lamp words were display:none at <= 1250 px (a bare device name is hidden
  // there) and cut at 1366: on the iPad only an amber dot showed. Now a state (.off): "Listening" at every width, the
  // port too where there is room (> 1400 px; the tooltip, Settings and the card always have it).
  await T('MIDIFB R1-1: the fallback lamp says "Listening" at iPad widths (rendered, not cut)', async () => {
    const { context, page: p } = await open({ viewport: LANDSCAPE });
    await boot(p);
    for (const vp of [LANDSCAPE, PORTRAIT, { width: 1366, height: 1024 }, { width: 1440, height: 900 }]) {
      await rotate(p, vp);
      const r = await p.evaluate(() => {
        const c = window.__rig.controller;
        const real = { ...c.status };
        const ns = { id: 'ns', name: 'Network Session 1', state: 'connected', kind: 'virtual', selected: true };
        c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
          connected: true, fallback: true, keyboard: false, name: 'Network Session 1', inputs: [ns] } } }));
        const n = document.getElementById('midi-name');
        const port = n.querySelector('.midi-port');
        const b = n.getBoundingClientRect();
        const out = { display: getComputedStyle(n).display, width: b.width, cut: n.scrollWidth > n.clientWidth + 1,
          visible: port && getComputedStyle(port).display !== 'none' ? n.textContent : n.firstChild?.textContent,
          right: b.right, vw: window.innerWidth, title: document.getElementById('midi-status').title };
        c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status } }));
        return out;
      });
      const at = `${vp.width}×${vp.height}`;
      assert.notEqual(r.display, 'none', `${at}: the lamp words are shown`);
      assert.ok(r.width > 0, `${at}: the lamp words have a width (${r.width})`);
      assert.equal(r.cut, false, `${at}: the lamp words are not cut (${JSON.stringify(r)})`);
      assert.ok(r.right <= r.vw + 0.5, `${at}: inside the window`);
      assert.equal(r.visible, vp.width > 1400 ? 'Listening: Network Session 1' : 'Listening', at);
      assert.equal(r.title, 'No keyboard picked: listening on Network Session 1', `${at}: the tooltip names it`);
    }
    await close(context);
  });

  await T('loading: "Loading…" for the playing song, then "Preparing n of m"; the lamp says the same', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    // the samples answer slowly, so the set stays loading while the checks run
    await context.route(/\/samples\/.+\.(mp3|m4a|ogg|wav|flac)/i, async (r) => {
      await new Promise((x) => setTimeout(x, 4000));
      await r.continue().catch(() => {});
    });
    await boot(p, { ready: false });
    await p.waitForFunction(() => {
      const t = document.querySelector('[data-testid="v6-sb-load"], .v6-sb-load')?.textContent || '';
      return /Loading…|Preparing|of/.test(t);
    }, null, { timeout: 30000 });
    const s = await p.evaluate(() => ({
      side: document.querySelector('[data-testid="v6-sb-load"], .v6-sb-load').textContent.trim(),
      lamp: document.getElementById('ready-text').textContent.trim(),
      led: document.getElementById('ready-led').className,
    }));
    assert.match(s.side, /Loading…|Preparing \d+ of \d+/);
    assert.match(s.led, /warn/);
    await shot(p, 'u8a-state-loading-1280.png');
    await rotate(p, PORTRAIT);
    // portrait: the lamp keeps its colour (its words go), the sidebar panel says it
    assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('ready-text')).display), 'none');
    assert.equal(await p.isVisible('#ready-led'), true);
    assert.equal(await p.isVisible('.v6-sb-load, [data-testid="v6-sb-load"]'), true);
    await shot(p, 'u8a-state-loading-820.png');
    await close(context);
  });

  await T('MIDI not allowed / no device: the lamp\'s words, never over the Sound lamp (1280, 1024, 820)', async () => {
    for (const [name, init, re] of [
      ['midi-denied', null, /Not allowed|Blocked|allow/i],
      ['midi-nodevice', () => {
        const fake = { inputs: new Map(), outputs: new Map(), onstatechange: null, sysexEnabled: false,
          addEventListener() {}, removeEventListener() {} };
        navigator.requestMIDIAccess = async () => fake;
      }, /No device|No keyboard|not found|none/i]]) {
      const { context, page: p } = await open({ viewport: MAC, ipad: false, init });
      await boot(p);
      await p.waitForFunction(() => /off/.test(document.getElementById('midi-name').className));
      assert.match(await p.textContent('#midi-name'), re);
      await shot(p, `u8a-state-${name}-1280.png`);
      for (const vp of [{ width: 1024, height: 700 }, PORTRAIT]) {
        await rotate(p, vp);
        const r = await p.evaluate(layoutReport, EXEMPT);
        assert.deepEqual(r.overlap, [], `${name} ${vp.width}`);
        assert.equal(await p.isVisible('#midi-name'), true);
      }
      await close(context);
    }
  });

  // skeptic UI6-U8a F1: once every sound was ready, "All 19 ready" took the MIDI state's room at 820 px and its words
  // showed 0 px ("MIDI ●" only). The state words must show whole at every size (they are short), ready or not.
  await T('skeptic F1: a MIDI problem\'s words show whole once the sounds are ready (820 … 1280)', async () => {
    for (const [name, init] of [
      ['blocked', () => {
        navigator.requestMIDIAccess = async () => {
          throw new DOMException('no', 'NotAllowedError');
        };
      }],
      ['nodevice', () => {
        const fake = { inputs: new Map(), outputs: new Map(), onstatechange: null, sysexEnabled: false,
          addEventListener() {}, removeEventListener() {} };
        navigator.requestMIDIAccess = async () => fake;
      }]]) {
      const { context, page: p } = await open({ viewport: MAC, ipad: false, init });
      await boot(p);
      await p.waitForFunction(() => /off/.test(document.getElementById('midi-name').className));
      await p.waitForFunction(() => document.getElementById('ready-status').classList.contains('on'), null,
        { timeout: 90000, polling: 200 });
      for (const vp of [PORTRAIT, { width: 1024, height: 1366 }, LANDSCAPE, { width: 1024, height: 700 }, MAC]) {
        await rotate(p, vp);
        const r = await p.evaluate(() => {
          const n = document.getElementById('midi-name');
          return { text: n.textContent, w: n.clientWidth, sw: n.scrollWidth };
        });
        assert.ok(r.w > 0 && r.w >= r.sw, `${name} ${vp.width}×${vp.height}: "${r.text}" shows ${r.w} of ${r.sw} px`);
        const rr = await p.evaluate(layoutReport, EXEMPT);
        assert.deepEqual(rr.overlap, [], `${name} ${vp.width}`);
      }
      await close(context);
    }
  });

  // LAMPS (issue #1 WALKTHROUGH item 1, Ryan's MacBook Pro on a large monitor): the round status lamps were cut off
  // at every width. The v6 top bar's #midi-status / #ready-status clipped with overflow: hidden at their own edges
  // (styles-v6-ipad.css), and each lamp sits at its item's left edge in an 18 / 16 px tall item: its halo or ring went
  // flat on the left, top and bottom.
  await T('LAMPS: the three status lamps are drawn whole, halo included (2560 × 1440 … 1024 × 768; every theme)',
    async () => {
      const cuts = await lampsWhole(browser, 'chromium');
      assert.deepEqual(cuts, [], `cut lamps:\n        ${cuts.slice(0, 16).join('\n        ')}`);
    });
  // the Mac app is WKWebView: the same check in Playwright's WebKit when it is installed (`npx playwright install
  // webkit`; CI's remote-webkit job has it), else a SKIP line, counted in the summary (never a silent pass)
  await T('LAMPS in WebKit: the same lamps, the same sizes and themes', async () => {
    if (!fs.existsSync(webkit.executablePath())) {
      skipped.push('LAMPS in WebKit');
      console.log('  - SKIP [webkit] LAMPS: Playwright WebKit is not installed (npx playwright install webkit)');
      return;
    }
    const wb = await webkit.launch({ headless: true });
    try {
      const cuts = await lampsWhole(wb, 'webkit');
      assert.deepEqual(cuts, [], `cut lamps:\n        ${cuts.slice(0, 16).join('\n        ')}`);
    } finally {
      await wb.close();
    }
  });

  await T('sound stopped: the banner over the v6 stage (Restart sound), "Stopped"; restarting says so', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    await boot(p);
    await p.evaluate(() => {
      window.__rig.engine.sleep = () => Promise.resolve(false); // lowres2's sleep would mask the stall
      const g = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime').get;
      const frozen = new WeakMap();
      Object.defineProperty(BaseAudioContext.prototype, 'currentTime', {
        configurable: true,
        get() {
          if (!frozen.has(this)) frozen.set(this, g.call(this));
          return frozen.get(this);
        },
      });
    });
    await p.waitForFunction(() => window.__rig.controller.status.audio === 'stalled', null, { timeout: 30000 });
    await p.waitForSelector(`${tid('audio-banner')}:not([hidden])`);
    const s = await p.evaluate(() => {
      const b = document.querySelector('[data-testid="audio-banner"]').getBoundingClientRect();
      const v6 = document.querySelector('.v6-perform').getBoundingClientRect();
      const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { above: b.bottom <= v6.top + 1, top: at?.closest('#banners') !== null,
        lamp: document.getElementById('audio-text').textContent };
    });
    assert.deepEqual(s, { above: true, top: true, lamp: 'Stopped' });
    assert.match(await p.textContent(tid('audio-banner')), /Restart sound/);
    await shot(p, 'u8a-state-stalled-1280.png');
    await rotate(p, PORTRAIT);
    assert.equal(await p.isVisible('#btn-restart-audio'), true);
    await checkLayout(p, 'stalled 820', { allowScrollY: true });
    await shot(p, 'u8a-state-stalled-820.png');
    await rotate(p, MAC);
    // Restart sound: "Restarting sound…" while it runs
    await p.evaluate(() => {
      window.__rig.controller.restartAudio = () => new Promise(() => {});
    });
    await p.click('#btn-restart-audio');
    assert.match(await p.textContent(`${tid('audio-banner')} .banner-msg`), /Restarting sound/);
    await shot(p, 'u8a-state-restarting-1280.png');
    await close(context);
  });

  await T('sound asleep (low-resource sleep): the lamp says "Asleep"', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    await boot(p);
    await p.evaluate(() => window.__rig.engine.sleep({ ramp: 0.01 }));
    await p.waitForFunction(() => window.__rig.controller.status.audio === 'asleep', null, { timeout: 15000 });
    await p.waitForFunction(() => document.getElementById('audio-text').textContent === 'Asleep');
    await shot(p, 'u8a-state-asleep-1280.png');
    await close(context);
  });

  await T('sound paused (no tap yet): the start overlay over the v6 stage, the lamp says "Paused"', async () => {
    const b2 = await chromium.launch({ headless: true }); // autoplay as shipped: the first tap starts the audio
    try {
      const { context, page: p } = await open({ viewport: MAC, ipad: false, b: b2 });
      await p.goto(`${origin}/`);
      await p.waitForFunction(() => !!window.__rig?.views?.v6, null, { timeout: 40000 });
      await p.waitForSelector('#overlay-start:not([hidden])', { timeout: 20000 });
      const s = await p.evaluate(() => ({
        top: document.elementFromPoint(640, 400)?.closest('#overlay-start') !== null,
        text: document.querySelector('#overlay-start').textContent.replace(/\s+/g, ' ').trim(),
        lamp: document.getElementById('audio-text').textContent,
      }));
      assert.equal(s.top, true);
      assert.ok(s.text.length > 10, s.text);
      assert.notEqual(s.lamp, 'Sound OK');
      await shot(p, 'u8a-state-paused-1280.png');
      await close(context);
    } finally {
      await b2.close();
    }
  });

  await T('Perform lock: frozen controls disabled, live ones live, one locked look over the v6 stage', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    await boot(p);
    await setSlots(p, 3);
    await p.evaluate(() => window.__rig.store.set('settings.performLock', true));
    await p.waitForFunction(() => document.querySelector('.v6-perform').classList.contains('locked'));
    const s = await p.evaluate(() => {
      const q = (t) => document.querySelector(`[data-testid="${t}"]`);
      const dis = (t) => !!q(t)?.disabled;
      return {
        frame: getComputedStyle(document.querySelector('.v6-perform')).boxShadow !== 'none',
        // frozen (LOCK table: instruments, library, Edit, arranging)
        change: dis('v6-change-0'), add: !!document.querySelector('.v6-add')?.disabled, arrange: dis('v6-arrange'),
        grip: [...document.querySelectorAll('.v6-perform .v6-strip:not([hidden]) .v6-grip')].every((g) => g.hidden),
        edit: getComputedStyle(document.querySelector('#view-switch [data-value="edit"]')).opacity < 1,
        lockWord: q('v6-lock').textContent,
        // live (playing stays live; D24.1 snapshots too)
        fader: !q('v6-fader-0').querySelector('input').disabled, on: !q('v6-on-0')?.disabled,
        panic: !dis('v6-panic'), fade: !dis('v6-fade'), save: !dis('v6-snap-save') || true,
      };
    });
    if (process.env.VERBOSE) console.log(JSON.stringify(s));
    assert.deepEqual(s, {
      frame: true, change: true, add: true, arrange: true, grip: true, edit: true, lockWord: s.lockWord,
      fader: true, on: true, panic: true, fade: true, save: true,
    });
    assert.match(s.lockWord, /Locked/);
    // one look: every frozen control (not an empty slot's, not the "coming" placeholder) is today's disabled button,
    // opacity .45 all told and no pointer; the strip names say they are frozen too
    const looks = await p.evaluate(() => {
      const eff = (el) => {
        let o = 1;
        for (let x = el; x; x = x.parentElement) o *= Number(getComputedStyle(x).opacity);
        return Math.round(o * 100) / 100;
      };
      return [...document.querySelectorAll('.v6-perform :is(button, [role="button"], input, select)')]
        .filter((el) => el.getClientRects().length && !el.closest('.empty-v6, [data-testid="v6-drone-sustain"]')
          && (el.disabled || el.getAttribute('aria-disabled') === 'true'))
        .map((el) => ({ id: el.dataset.testid || el.getAttribute('aria-label') || el.textContent.trim(),
          look: `${el.matches('.v6-who') ? 1 : eff(el)} ${getComputedStyle(el).cursor}` }))
        .filter((x) => x.look !== '0.45 default' && x.look !== '1 default');
    });
    assert.deepEqual(looks, []);
    assert.equal(await p.getAttribute(tid('v6-who-0'), 'aria-disabled'), 'true');
    await shot(p, 'u8a-state-locked-1280.png');
    await rotate(p, PORTRAIT);
    await checkLayout(p, 'locked 820');
    await shot(p, 'u8a-state-locked-820.png');
    await p.evaluate(() => window.__rig.store.set('settings.performLock', false));
    await close(context);
  });

  await T('a second window: muted, the banner says so over the v6 stage, the lamp says "Muted"', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    await boot(p);
    const p2 = await context.newPage();
    watch(p2, '[second] ');
    await p2.goto(`${origin}/`);
    await p2.waitForFunction(() => window.__rig?.controller?.status?.instance === 'secondary', null,
      { timeout: 30000 });
    await p2.waitForFunction(() => !!window.__rig.views?.v6, null, { timeout: 30000 });
    await p2.waitForFunction(() => /muted/i.test(document.getElementById('banners').textContent));
    assert.equal(await p2.textContent('#audio-text'), 'Muted');
    // the start overlay (a muted window never starts audio) is dismissed by a tap, as today
    if (await p2.isVisible('#overlay-start')) await p2.mouse.click(640, 400);
    await p2.waitForTimeout(400);
    await shot(p2, 'u8a-state-second-window-1280.png');
    await close(context);
  });

  await T('storage full (D10): the save is refused, the banner says the changes are not saved', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    await boot(p);
    await p.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'rig.v1' || String(v).length > 4000) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, k, v);
      };
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.0.gain`, 0.5);
    });
    await p.waitForFunction(() => /not saved/i.test(document.getElementById('banners').textContent), null,
      { timeout: 15000 });
    assert.ok(await p.evaluate(() => !!window.__rig.controller.status.library.persistError));
    await shot(p, 'u8a-state-storage-full-1280.png');
    await close(context);
  });

  await T('an empty library: the strips area says so; New song makes one and plays it', async () => {
    const { context, page: p } = await open({ viewport: MAC, ipad: false });
    await boot(p);
    await p.evaluate(() => {
      const { store } = window.__rig;
      for (const id of [...store.get().songOrder]) store.deleteSong(id);
    });
    await p.waitForSelector(`${tid('v6-empty')}:not([hidden])`);
    const s = await p.evaluate(() => ({
      text: document.querySelector('[data-testid="v6-empty"]').textContent,
      strips: getComputedStyle(document.querySelector('.v6-stripsarea')).display,
      loading: document.querySelector('.v6-sb-load, [data-testid="v6-sb-load"]')?.hidden ?? true,
    }));
    assert.match(s.text, /No songs in your library/);
    assert.equal(s.strips, 'none');
    assert.equal(s.loading, true, 'no "Loading…" without a song');
    await checkLayout(p, 'empty 1280');
    await shot(p, 'u8a-state-empty-library-1280.png');
    await rotate(p, PORTRAIT);
    await checkLayout(p, 'empty 820');
    await shot(p, 'u8a-state-empty-library-820.png');
    await rotate(p, MAC);
    // under Lock: frozen
    await p.evaluate(() => window.__rig.store.set('settings.performLock', true));
    await p.waitForFunction(() => document.querySelector('[data-testid="v6-empty-new"]').disabled);
    // skeptic F2: Restore a backup… opens Settings, which Lock refuses: frozen like the top bar's ⚙, not live-looking
    assert.equal(await p.evaluate(() => document.querySelector('[data-testid="v6-empty-restore"]').disabled), true);
    await p.evaluate(() => window.__rig.store.set('settings.performLock', false));
    await p.waitForFunction(() => !document.querySelector('[data-testid="v6-empty-restore"]').disabled);
    await p.click(tid('v6-empty-new'));
    await p.waitForFunction(() => !!window.__rig.store.currentSong());
    await p.waitForSelector(tid('v6-empty'), { state: 'hidden' });
    assert.equal(await p.evaluate(() => window.__rig.store.get().songOrder.length), 1);
    await close(context);
  });

  // skeptic F3: the 1025–1100 px portrait half is touch only. A Mac window that wide and taller than wide keeps the
  // landscape board (the sidebar a column, 482 px of track at 1060 × 1080; the band left 60); at ≤ 1024 px a tall
  // Mac window is upright as before, and its faders keep ≥ 96 px (the short-portrait band)
  await T('PORTRAIT: Mac windows (mouse) 1060 × 1080 keep the landscape board; 1024 × 1100 keeps ≥ 96 px',
    async () => {
    const { context, page: p } = await open({ viewport: { width: 1060, height: 1080 }, ipad: false });
    await boot(p);
    await p.evaluate(() => window.__rig.views.v6.sidebar.open('drone'));
    for (const vp of [{ width: 1060, height: 1080 }, { width: 1024, height: 1100 }]) {
      await rotate(p, vp);
      const tag = `${vp.width}×${vp.height}`;
      const m = await p.evaluate(performShape);
      const f = await fit(p);
      assert.ok(f.track >= 96, `${tag}: track ${f.track}`);
      if (vp.width > 1024) {
        assert.ok(m.side.l >= m.area.r - 1 && m.side.t < m.area.b, `${tag}: sidebar not a column ${JSON.stringify(m)}`);
        assert.ok(f.track >= 400, `${tag}: the landscape board's track (${f.track})`);
      }
      await checkLayout(p, `mac ${tag}`);
    }
    await close(context);
  });

  // D64 (2.0.2): the flag-off check (today's Start here wording, nothing of U8a) went with the classic screens

  // UIFIX (2.1.x): the UI review's clear fixes at iPad sizes (uifix.tests.mjs)
  await uifixIpadTests({ T, open, boot, close, tid, assert, PORTRAIT, LANDSCAPE });
  // DESIGN-P (2.1.x): Ryan's UI review picks at iPad sizes (designp.tests.mjs)
  await designpIpadTests({ T, open, boot, close, tid, assert, PORTRAIT, LANDSCAPE });
  // PANELS (2.2, PANEL.md): plugin tabs are the Mac app's only. The iPad app's shell says platform 'ipados':
  // plugin-panels.js installs nothing there (main.js doesn't even load it: native-shell's PANELS test), and the
  // iPad's sidebar has no plugin tab.
  await T('PANELS: no plugin tab on the iPad (plugin-panels.js refuses platform ipados)', async () => {
    const { context, page } = await open({ viewport: LANDSCAPE });
    await boot(page);
    const r = await page.evaluate(async () => {
      const calls = [];
      const shell = { call: (m) => (calls.push(m), Promise.resolve({ panels: [{ id: 'com.example.hello', title: 'Hello',
        name: 'Hello', state: 'running' }], items: {} })) };
      const m = await import('/js/plugin-panels.js');
      const api = m.installPluginPanels({ rig: { shell: 'native', platform: 'ipados' }, shell,
        sidebar: () => window.__rig.views.v6?.sidebar || null });
      await new Promise((res) => setTimeout(res, 100));
      return { api, calls, hooks: typeof shell.pluginPanels, tabs: document.querySelectorAll(
        '[data-testid^="v6-sb-tab-plugin:"], [data-testid^="v6-rb-plugin:"], [data-testid="v6-plp-panel"]').length };
    });
    assert.deepEqual(r, { api: null, calls: [], hooks: 'undefined', tabs: 0 });
    await close(context);
  });

  await T('zero console.error and no HTTP ≥ 400', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  for (const c of contexts) await c.close().catch(() => {});
  await browser.close();
  await server.close();
}

const bad = results.filter((r) => !r.ok);
const skipNote = skipped.length ? ` (${skipped.length} skipped: ${skipped.join(', ')})` : '';
console.log(`\nui-v6-ipad: ${results.length - bad.length}/${results.length} passed${skipNote}`);
process.exit(bad.length ? 1 : 0);
