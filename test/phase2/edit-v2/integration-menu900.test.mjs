// MENU900 (Ryan 2026-12-02: "make sure the instrument picker properly scales with more instruments"): the real app
// (server.js + the web engine) with 900 SYNTHETIC My Samples packs, one instrument each, as the Sunday Keys
// conversion makes them (generated in a temp folder: a 0.1 s sine per note, hardlinked; no real content). Both pickers:
//   H-v2 Edit's "Change instrument" menu (views/edit/panels/slot.js) and the UI v6 chooser (views/v6/edit/chooser.js):
//   My Samples by library, then category, folded by default; long lists drawn CHUNK at a time; type-to-search over
//   name, library and category with the keyboard; Recent; the open time and the first keystroke's result inside a
//   budget; no heap growth from opening and closing it 20 times.
// Budgets: measured on the Mac mini (M-series, Chromium 141) at 900 packs: menu open 5.5 ms / chooser 4.4 ms, a
// keystroke ≤ 7 ms. The budgets are 30× that for CI's 2-CPU box. Before MENU900 the menu drew all 943 rows
// (2853 nodes) and had no search box; the row cap below fails that.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { chromium } from 'playwright';
import { ROOT } from './harness.mjs';
import { MIDI_PERMISSIONS, pinTheme } from '../../integration/lib.mjs';

const require = createRequire(import.meta.url);
const { createServer } = require(path.join(ROOT, 'server.js'));

const N = 900;
const OPEN_BUDGET_MS = 200;
const KEY_BUDGET_MS = 200;
const ROWS_MAX = 250; // menu rows drawn at open (built-ins ~45, the folds, Recent, a chunk of the current category)
const HEAP_GROWTH_MAX_MB = 1;
const CATS = ['Piano', 'Keys', 'Organ', 'Strings', 'Leads', 'Arps', 'Bass', 'Guitar'];
const WORDS = ['Church', 'Juno', 'Warm', 'Glass', 'Shimmer', 'Felt', 'Velvet', 'Analog', 'Tape', 'Air'];

let server;
let browser;
let dir;
const errors = [];
let origin;

/** A 16-bit mono 22.05 kHz sine WAV of 0.1 s. */
function wav() {
  const n = 2205;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(22050, 24);
  b.writeUInt32LE(44100, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(6000 * Math.sin(i / 8)), 44 + i * 2);
  return b;
}
/** 300 pads, 520 in eight other categories, 75 with no group (their "(Sunday Keys)": Sunday Keys › Other), 5 mine. */
function makePacks(root) {
  const tone = path.join(root, '.tone.wav');
  fs.writeFileSync(tone, wav());
  for (let k = 0; k < N; k++) {
    const mine = k >= N - 5;
    const cat = k < 300 ? 'Pads' : CATS[k % CATS.length];
    const name = mine ? `Mine ${k}` : `${WORDS[k % WORDS.length]} ${cat.replace(/s$/, '')} ${k} (Sunday Keys)`;
    const slug = `sk-${String(k).padStart(4, '0')}`;
    fs.mkdirSync(path.join(root, slug, 'a'), { recursive: true });
    for (const note of ['C3', 'C5']) fs.linkSync(tone, path.join(root, slug, 'a', `${note}.wav`));
    const inst = { id: slug, name, ext: 'wav', layers: [{ dir: 'a', notes: ['C3', 'C5'] }], release: 0.3 };
    if (!mine && k < N - 80) inst.group = `Sunday Keys / ${cat}`;
    fs.writeFileSync(path.join(root, slug, 'manifest.json'), JSON.stringify({ instruments: [inst] }));
  }
}

async function openApp(ui6) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await pinTheme(context, 'classic');
  await context.grantPermissions(MIDI_PERMISSIONS, { origin });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.goto(`${origin}/?ui6=${ui6 ? 1 : 0}`, { timeout: 30000 });
  const until = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  await until(() => !!(window.__rig && window.__rig.views));
  const overlay = await page.$('#overlay-start:not([hidden])');
  if (overlay) await overlay.click();
  await until((n) => (window.__rig.engine.listInstruments?.() || []).filter((x) => x.ref.id.startsWith('user:')).length
    === n, N, 60000);
  await page.evaluate(() => window.__rig.ctx.setView('edit'));
  const cdp = await context.newCDPSession(page);
  const heapMB = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
  };
  return { context, page, until, heapMB, ev: (fn, arg) => page.evaluate(fn, arg) };
}
const SK = '.ev2-slot-mlib[aria-label="Sunday Keys"]';
const median = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-menu900-'));
  makePacks(dir);
  server = createServer({ appDir: path.join(ROOT, 'app'), port: 0, userSamples: [dir] });
  origin = `http://127.0.0.1:${(await server.listen()).port}`;
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => {
  await browser?.close().catch(() => {});
  await server?.close?.();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test(`H-v2 Edit menu at ${N} packs: folded libraries, lazy rows, type-to-search, keyboard pick, Recent, budgets`,
  { timeout: 300000 }, async () => {
    const { context, page, until, heapMB, ev } = await openApp(false);
    try {
      const chg = '#view-edit .ev2-slot-chg';
      const menu = '#view-edit .ev2-slot-menu';
      await page.waitForSelector(chg);
      const openOnce = () => ev(([c, m]) => {
        const t0 = performance.now();
        document.querySelector(c).click();
        document.querySelector(m).getBoundingClientRect();
        return performance.now() - t0;
      }, [chg, menu]);
      const close = async () => {
        await page.keyboard.press('Escape');
        await until((m) => document.querySelector(m).hidden, menu);
      };
      const times = [];
      for (let k = 0; k < 5; k++) {
        times.push(await openOnce());
        if (k < 4) await close();
      }
      const open = await ev((m) => {
        const el = document.querySelector(m);
        const lib = el.querySelector('.ev2-slot-mfold[data-fold="Sunday Keys"]');
        return {
          rows: el.querySelectorAll('.ev2-slot-mi').length,
          search: !!el.querySelector('input[type="search"]'),
          lib: lib && { expanded: lib.getAttribute('aria-expanded'), n: lib.querySelector('small')?.textContent },
          mine: el.querySelectorAll('.ev2-slot-mlib[aria-label="My Samples"] .ev2-slot-mi[data-value]').length,
          focused: document.activeElement?.getAttribute('aria-checked'),
        };
      }, menu);
      assert.ok(median(times) < OPEN_BUDGET_MS, `open ${times.map((x) => x.toFixed(1))} ms`);
      assert.ok(open.rows < ROWS_MAX, `${open.rows} rows drawn at open`);
      assert.ok(open.search, 'a search box');
      assert.deepEqual(open.lib, { expanded: 'false', n: '895' }, 'Sunday Keys: one folded row');
      assert.equal(open.mine, 5, 'a small library (≤ 12) opens unfolded');
      assert.equal(open.focused, 'true', 'the current instrument has the focus');

      // unfold Sunday Keys → its categories (folded); unfold Pads → CHUNK rows and "Show more"
      await page.click(`${menu} .ev2-slot-mfold[data-fold="Sunday Keys"]`);
      const cats = await ev((m) => [...document.querySelectorAll(`${m} .ev2-slot-mfold.l2`)]
        .map((b) => [b.querySelector('span').textContent, b.getAttribute('aria-expanded')]), menu);
      assert.deepEqual(cats.map((c) => c[0]), ['Piano', 'Keys', 'Organ', 'Pads', 'Strings', 'Leads', 'Arps', 'Guitar',
        'Bass', 'Other']);
      assert.ok(cats.every((c) => c[1] === 'false'));
      await page.click(`${menu} .ev2-slot-mfold[data-fold="Sunday Keys\u0001Pads"]`);
      const pads = await ev(([m, sk]) => ({
        rows: document.querySelectorAll(`${m} ${sk} .ev2-slot-mi[data-value]`).length,
        more: document.querySelector(`${m} .ev2-slot-mmore`)?.textContent,
        first: document.querySelector(`${m} ${sk} .ev2-slot-mi[data-value] span`)?.textContent,
      }), [menu, SK]);
      assert.equal(pads.rows, 100, 'the first 100 of 300 pads');
      assert.equal(pads.more, 'Show 100 more (200 not shown)');
      assert.match(pads.first, /^\w+ Pad \d+$/, 'the library suffix is left off under its heading');
      await page.click(`${menu} .ev2-slot-mmore`);
      assert.equal(await ev(([m, sk]) => document.querySelectorAll(`${m} ${sk} .ev2-slot-mi[data-value]`).length,
        [menu, SK]), 200);

      // type-to-search: a letter on a row goes to the box; the first keystroke's result inside the budget
      await page.focus(`${menu} .ev2-slot-mi[data-value]`);
      const t0 = await ev(() => performance.now());
      await page.keyboard.press('g');
      const first = await ev(([m, t]) => ({
        ms: performance.now() - t,
        value: document.querySelector(`${m} input[type="search"]`).value,
        focus: document.activeElement?.type,
        hits: document.querySelectorAll(`${m} .ev2-slot-mi[data-value]`).length,
      }), [menu, t0]);
      assert.equal(first.value, 'g');
      assert.equal(first.focus, 'search');
      assert.ok(first.ms < KEY_BUDGET_MS, `first keystroke ${first.ms.toFixed(1)} ms`);
      assert.ok(first.hits > 0 && first.hits <= 101, `${first.hits} rows (a chunk)`);
      await page.keyboard.type('lass pad 2');
      const res = await ev((m) => [...document.querySelectorAll(`${m} .ev2-slot-mi[data-value]`)].slice(0, 3)
        .map((b) => [b.querySelector('span').textContent, b.querySelector('.ev2-slot-mi-where')?.textContent]), menu);
      assert.deepEqual(res[0], ['Glass Pad 23', 'Sunday Keys · Pads'], JSON.stringify(res));
      // ↓ to the first result, Enter picks it (the slot takes it), the menu closes
      await page.keyboard.press('ArrowDown');
      const want = await ev(() => document.activeElement?.dataset.value);
      await page.keyboard.press('Enter');
      await until((m) => document.querySelector(m).hidden, menu);
      const slot0 = await ev(() => {
        const s = window.__rig.store.currentSong().patch.slots[0].instrument;
        return `${s.type}:${s.id}`;
      });
      assert.equal(slot0, want);
      // reopened: Recent holds it; Esc with text in the box clears it, the next Esc closes
      await openOnce();
      assert.deepEqual(await ev((m) => [...document.querySelectorAll(`${m} .ev2-slot-mg[aria-label="Recent"] `
        + '.ev2-slot-mi')].map((b) => b.dataset.value), menu), [want]);
      await page.keyboard.type('zzzz');
      assert.equal(await ev((m) => document.querySelector(`${m} .ev2-slot-mg-head`).textContent, menu),
        'No sound has that name');
      await page.keyboard.press('Escape');
      assert.equal(await ev((m) => [document.querySelector(m).hidden, document.querySelector(`${m} input`).value]
        .join(), menu), 'false,');
      await close();

      // no heap growth from listing: 20 more opens and closes
      const h0 = await heapMB();
      for (let k = 0; k < 20; k++) {
        await openOnce();
        await close();
      }
      const h1 = await heapMB();
      assert.ok(h1 - h0 < HEAP_GROWTH_MAX_MB, `heap ${h0.toFixed(2)} → ${h1.toFixed(2)} MB`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

test(`UI v6 chooser at ${N} packs: folded libraries, lazy tiles, type-to-search, Enter, budgets`, { timeout: 300000 },
  async () => {
    const { context, page, until, heapMB, ev } = await openApp(true);
    try {
      const chg = '[data-testid="v6e-change"]';
      const dlg = '[data-testid="v6e-chooser"]';
      await page.waitForSelector(chg, { timeout: 30000 });
      const openOnce = () => ev(([c, d]) => {
        const t0 = performance.now();
        document.querySelector(c).click();
        document.querySelector(d).getBoundingClientRect();
        return performance.now() - t0;
      }, [chg, dlg]);
      const close = async () => {
        await page.click('[data-testid="v6e-ch-cancel"]');
        await until((d) => !document.querySelector(d), dlg);
      };
      const times = [];
      for (let k = 0; k < 5; k++) {
        times.push(await openOnce());
        await close();
      }
      assert.ok(median(times) < OPEN_BUDGET_MS, `open ${times.map((x) => x.toFixed(1))} ms`);
      await openOnce();
      const lib = await ev(() => {
        const b = document.querySelector('.v6e-ch-lib[data-lib="Sunday Keys"]');
        return { expanded: b?.getAttribute('aria-expanded'), n: b?.querySelector('small')?.textContent,
          mine: document.querySelector('.v6e-ch-cat[data-kind="lib\u0001My Samples"] small')?.textContent };
      });
      assert.deepEqual(lib, { expanded: 'false', n: '895', mine: '5' });
      // unfold: the categories under it, the first chosen; Pads draws 100 tiles + "Show more"
      await page.click('.v6e-ch-lib[data-lib="Sunday Keys"]');
      await page.click('.v6e-ch-cat[data-kind="cat\u0001Sunday Keys\u0001Pads"]');
      const pads = await ev(() => ({
        tiles: document.querySelectorAll('.v6e-ch-tile').length,
        more: document.querySelector('[data-testid="v6e-ch-more"]')?.textContent,
      }));
      assert.equal(pads.tiles, 100);
      assert.equal(pads.more, 'Show 100 more (200 not shown)');
      // scrolling to the end draws the next chunk
      await ev(() => document.querySelector('[data-testid="v6e-ch-more"]').scrollIntoView());
      await until(() => document.querySelectorAll('.v6e-ch-tile').length >= 200);
      // type-to-search from a tile; the first keystroke's result in budget; Enter chooses the best match
      await page.focus('.v6e-ch-tile');
      const t0 = await ev(() => performance.now());
      await page.keyboard.press('g');
      const first = await ev((t) => ({ ms: performance.now() - t,
        value: document.querySelector('[data-testid="v6e-ch-search"]').value,
        tiles: document.querySelectorAll('.v6e-ch-tile').length }), t0);
      assert.equal(first.value, 'g');
      assert.ok(first.ms < KEY_BUDGET_MS, `first keystroke ${first.ms.toFixed(1)} ms`);
      assert.ok(first.tiles > 0 && first.tiles <= 100, `${first.tiles} tiles`);
      await page.keyboard.type('lass pad 2');
      await page.keyboard.press('Enter');
      const chosen = await ev(() => ({ use: document.querySelector('[data-testid="v6e-ch-use"]').textContent,
        top: document.querySelector('.v6e-ch-tile small')?.textContent }));
      assert.equal(chosen.use, 'Use Glass Pad 23 (Sunday Keys)');
      assert.equal(chosen.top, 'sampled · Sunday Keys · Pads');
      // menu900-skeptic S2: ⌘. in the search box still panics (the Chrome version hears it on document)
      const offs = await ev(() => {
        const e = window.__rig.engine;
        window.__offs = 0;
        const was = e.allNotesOff.bind(e);
        e.allNotesOff = (...a) => {
          window.__offs += 1;
          return was(...a);
        };
        document.querySelector('[data-testid="v6e-ch-search"]').focus();
        return window.__offs;
      });
      await page.keyboard.press('Meta+Period');
      assert.equal(await ev(() => window.__offs) - offs, 1, '⌘. in the chooser search panics');
      await page.focus('[data-testid="v6e-ch-search"]');
      // Esc: the search first, then the dialog
      await page.keyboard.press('Escape');
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-ch-search"]')?.value), '');
      await page.keyboard.press('Escape');
      await until((d) => !document.querySelector(d), dlg);

      const h0 = await heapMB();
      for (let k = 0; k < 20; k++) {
        await openOnce();
        await close();
      }
      const h1 = await heapMB();
      assert.ok(h1 - h0 < HEAP_GROWTH_MAX_MB, `heap ${h0.toFixed(2)} → ${h1.toFixed(2)} MB`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

test('Settings › My Samples names the libraries the pickers show them under (not “My Samples” for all 900)',
  { timeout: 120000 }, async () => {
    const { context, page, until, ev } = await openApp(false);
    try {
      await ev(() => window.__rig.ctx.openSettings({ section: 'samples' }));
      const want = `${N} sample instruments in the instrument picker under “Sunday Keys” and “My Samples”.`;
      await until(() => !!document.querySelector('.st-samples-status')?.textContent);
      await until((w) => document.querySelector('.st-samples-status').textContent === w, want, 10000)
        .catch(async () => assert.equal(await page.textContent('.st-samples-status'), want));
      await ev(() => window.__rig.ctx.closeSettings());
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
