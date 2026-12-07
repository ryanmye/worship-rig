#!/usr/bin/env node
// V6ONLY (D64, Ryan): the new layout (v6) is the only layout from 2.0, Mac app, iPad app and Chrome. The real app
// (app/index.html) in Chromium against server.js:
//   - no flag → the v6 Perform, the v6 Edit and the v6 Settings, at a Mac size (1280 × 800) and the iPad sizes
//     (820 × 1180, 1180 × 820, touch);
//   - a stored library from before D64 (settings.uiV6 absent, false or true) still gives v6, and its settings.uiV6
//     is kept exactly as it was (ignored but kept: store.js still normalises and persists it);
//   - Settings' "Try the new layout (preview)" row (setting-row-ui-v6 / setting-ui-v6) is gone;
//   - `?ui6=0` (test-only, URL-only; removed with the classic code, D64) gives the classic screens and stores
//     nothing: after a deliberate Settings change the stored library differs only in that setting;
//   - no link, href or location write in app/ (incl. the web remote, app/remote/) or the native remote sources
//     produces `ui6=0` (a static scan);
//   - zero console.error and no HTTP ≥ 400.
//   node test/phase2/v6-only/run.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { CLASSIC_Q } from '../../classic-ui.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const APP = path.join(ROOT, 'app');
const { createServer } = require(path.join(ROOT, 'server.js'));

const results = [];
const T = async (name, fn) => {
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

const MAC = { viewport: { width: 1280, height: 800 } };
const IPAD = { hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const SIZES = [
  ['Mac 1280×800', MAC],
  ['iPad portrait 820×1180', { viewport: { width: 820, height: 1180 }, ...IPAD }],
  ['iPad landscape 1180×820', { viewport: { width: 1180, height: 820 }, ...IPAD }],
];
const STORAGE_KEY = 'rig.v1';

const server = createServer({ appDir: APP, port: 0 });
const info = await server.listen();
const origin = `http://127.0.0.1:${info.port}`;
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const errors = [];

/**
 * A page in a fresh context. `uiV6`: undefined = a fresh library (nothing stored); 'absent' / false / true = a
 * library stored before D64 with settings.uiV6 absent or holding that value (written once, before the first load).
 */
async function open(opts, uiV6) {
  const context = await browser.newContext(opts);
  if (uiV6 !== undefined) {
    await context.addInitScript(({ key, v }) => {
      if (sessionStorage.getItem('v6only-seeded')) return; // once: a reload keeps what the app stored
      sessionStorage.setItem('v6only-seeded', '1');
      const settings = { theme: 'sanctuary' };
      if (v !== 'absent') settings.uiV6 = v;
      localStorage.setItem(key, JSON.stringify({ schema: 2, songs: {}, setlists: {}, settings, meta: {} }));
    }, { key: STORAGE_KEY, v: uiV6 });
  }
  await pinTheme(context, 'sanctuary');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  return { context, page };
}
async function boot(page, q = '') {
  await page.goto(`${origin}/${q}`);
  await waitRigReady(page, { timeout: 40000 });
  await page.evaluate(() => window.__rig.viewsReady);
  await page.waitForFunction(() => !!window.__rig.views.settings && !!window.__rig.views.edit, null,
    { timeout: 30000, polling: 100 });
}
/** Which layout each screen shows (v6 or today's classic). */
const layout = (page) => page.evaluate(() => ({
  perform: window.__rig.views.v6 ? 'v6' : (document.querySelector('#view-perform > .perform') ? 'classic' : '?'),
  performDom: !!document.querySelector('#view-perform > .v6[data-testid="v6-perform"]'),
  edit: document.querySelector('#view-edit [data-testid="v6-edit"]') ? 'v6'
    : (document.querySelector('#view-edit .ev2') ? 'classic' : '?'),
  settings: window.__rig.views.settings?.v6 ? 'v6' : 'classic',
}));
/** Wait until all three screens are v6 (the v6 modules load asynchronously); returns layout(). */
async function v6Everywhere(page) {
  await page.waitForFunction(() => !!window.__rig.views.v6
    && !!document.querySelector('#view-edit [data-testid="v6-edit"]') && !!window.__rig.views.settings?.v6, null,
    { timeout: 20000, polling: 100 }).catch(() => {});
  return layout(page);
}
const V6 = { perform: 'v6', performDom: true, edit: 'v6', settings: 'v6' };
const CLASSIC = { perform: 'classic', performDom: false, edit: 'classic', settings: 'classic' };
const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), STORAGE_KEY);

try {
  for (const [what, opts] of SIZES) {
    await T(`no flag → v6 Perform, Edit and Settings (${what})`, async () => {
      const { context, page } = await open(opts);
      try {
        await boot(page);
        assert.deepEqual(await v6Everywhere(page), V6);
        assert.equal('uiV6' in (await page.evaluate(() => window.__rig.store.get().settings)), false,
          'nothing written to settings.uiV6');
      } finally {
        await context.close();
      }
    });
  }

  for (const [what, opts] of [SIZES[0], SIZES[1]]) {
    for (const v of ['absent', false, true]) {
      await T(`a library stored before D64 (settings.uiV6 ${v}) still gives v6, uiV6 kept as stored (${what})`,
        async () => {
          const { context, page } = await open(opts, v);
          try {
            await boot(page);
            assert.deepEqual(await v6Everywhere(page), V6);
            // ignored but kept: store.js normalises it (true or absent) and persists it as before
            const lib = await stored(page);
            if (v === true) assert.equal(lib.settings.uiV6, true, 'a stored true is kept');
            else assert.equal('uiV6' in lib.settings, false, 'absent (false normalises to absent) stays absent');
            // a reload changes nothing
            await boot(page);
            assert.deepEqual(await v6Everywhere(page), V6);
          } finally {
            await context.close();
          }
        });
    }
  }

  await T('Settings has no "Try the new layout (preview)" row (setting-row-ui-v6 / setting-ui-v6)', async () => {
    for (const q of ['', CLASSIC_Q]) {
      const { context, page } = await open(MAC);
      try {
        await boot(page, q);
        await page.evaluate(() => window.__rig.views.settings.open({ section: 'perform' }));
        await page.waitForFunction((v6) => window.__rig.views.settings.isOpen
          && (!v6 || !!window.__rig.views.settings.v6)
          && !!document.querySelector('[data-testid="setting-row-chart-view"]'), !q, { timeout: 10000, polling: 100 });
        const r = await page.evaluate(() => ({
          row: document.querySelectorAll('[data-testid="setting-row-ui-v6"], [data-testid="setting-ui-v6"]').length,
          words: /Try the new layout/.test(document.body.textContent),
        }));
        assert.deepEqual(r, { row: 0, words: false }, `with ${q || 'no flag'}`);
      } finally {
        await context.close();
      }
    }
  });

  for (const [what, opts] of [SIZES[0], SIZES[2]]) {
    await T(`?ui6=0 → classic screens; using Settings stores nothing but the setting changed (${what})`, async () => {
      const { context, page } = await open(opts, true); // a stored true: ?ui6=0 must not touch it
      try {
        await boot(page, CLASSIC_Q);
        await page.waitForTimeout(500); // anything v6 would have started loading by now
        assert.deepEqual(await layout(page), CLASSIC);
        assert.equal(await page.evaluate(() => !!document.querySelector('link[data-v6-css], '
          + 'link[data-v6-settings-css], link[href*="styles-v6"]')), false, 'no v6 stylesheet');
        assert.equal(await page.evaluate(() => window.__rig.store.get().settings.uiV6), true, 'in memory: kept');
        await page.evaluate(() => window.__rig.store.persistNow());
        const before = await stored(page);
        assert.equal(before.settings.uiV6, true, 'stored: kept');
        assert.notEqual(before.settings.chartView, false);
        // a deliberate change through today's Settings (Look › Perform view › Chord charts off)
        await page.evaluate(() => window.__rig.views.settings.open({ section: 'perform' }));
        await page.click('[data-testid="setting-chart-view"]');
        await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).settings.chartView === false,
          STORAGE_KEY, { timeout: 10000, polling: 100 });
        const after = await stored(page);
        const { chartView, ...rest } = after.settings;
        assert.equal(chartView, false);
        assert.deepEqual(rest, before.settings, 'settings: only chartView changed; uiV6 still true');
        assert.deepEqual({ ...after, settings: null, meta: null }, { ...before, settings: null, meta: null },
          'the rest of the library is unchanged');
        assert.deepEqual(after.meta, before.meta, 'meta unchanged');
        assert.deepEqual(await layout(page), CLASSIC, 'still classic');
      } finally {
        await context.close();
      }
    });
  }

  await T('static: nothing in app/ (incl. the web remote) or the native remote sources produces ui6=0', async () => {
    // Producers would be a link / href / location write / searchParams.set carrying ui6=0. Comments may name the
    // override; code may only read it (app/js/ui-layout.js, the one reader).
    const files = [];
    const walk = (dir, keep) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'samples' && e.name !== 'node_modules' && e.name !== 'build') walk(p, keep);
        } else if (keep(p)) files.push(p);
      }
    };
    walk(APP, (p) => /\.(m?js|html|css|json|webmanifest)$/.test(p));
    for (const d of ['native/core/src', 'native/core/include', 'native/apple/Sources']) {
      const abs = path.join(ROOT, d);
      if (fs.existsSync(abs)) walk(abs, (p) => /\.(swift|m|mm|c|cc|cpp|h|html|js)$/.test(p));
    }
    // skeptic V6ONLY #1: the Electron / server entry points too (a shell URL would get a query there)
    for (const f of ['main.js', 'preload.js', 'server.js']) {
      if (fs.existsSync(path.join(ROOT, f))) files.push(path.join(ROOT, f));
    }
    assert.ok(files.some((f) => f.includes(`${path.sep}remote${path.sep}`)), 'the web remote pages are scanned');
    const strip = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    const bad = [];
    for (const f of files) {
      const code = strip(fs.readFileSync(f, 'utf8'));
      const rel = path.relative(ROOT, f);
      const producer = /ui6\s*=\s*0|ui6=['"`]?\s*\+|['"`]ui6['"`]\s*,\s*['"`]?0|\bui6['"`]?\s*:\s*['"`]?0/;
      if (producer.test(code)) bad.push(`${rel}: ui6=0`);
      // the parameter's name may only be read, and only by ui-layout.js
      for (const m of code.matchAll(/(\w+)\(\s*['"`]ui6['"`]/g)) {
        if (!(rel === path.join('app', 'js', 'ui-layout.js') && m[1] === 'get')) bad.push(`${rel}: ${m[0]}`);
      }
    }
    assert.deepEqual(bad, [], 'producers / readers of ui6');
  });

  await T('zero console.error, no HTTP ≥ 400', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  await server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nv6-only: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.name}`);
  process.exit(1);
}
