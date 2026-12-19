#!/usr/bin/env node
// Chart suite (D7; C-SHIP / D33: ships in 2.0; app/js/views/v6/chart/ on the shared app/js/views/chart/ modules).
// The real app (app/index.html) in Chromium:
//   ?chart=1 / ?chart=0 at boot and __rig.setChartView on the v6 Perform (D64, 2.0.2: the classic chart view and its
//   tests are gone); zero console.error and no HTTP ≥ 400.
//   UI v6 U7b (v6.tests.mjs, both flags on and the combinations): the Chart sidebar module and the stage with mini
//   faders, text size in %, the Edit chart dialog, iPad layouts (screenshots u7b-*.png, or U7B_SHOTS=<dir>).
//   node test/phase2/chart/run.mjs
//   CHART_ONLY_TODAY=1 skips the v6 part; CHART_V6_ONLY=<regex> runs only the matching v6 tests (+ the console check)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { v6Tests } from './v6.tests.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const APP = path.join(ROOT, 'app');
const SHOTS = path.join(HERE, 'screenshots');
const { createServer } = require(path.join(ROOT, 'server.js'));
const VERBOSE = !!process.env.VERBOSE;
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const V6_ONLY = process.env.CHART_V6_ONLY ? new RegExp(process.env.CHART_V6_ONLY) : null;
const T = async (name, fn) => {
  if (V6_ONLY && !(name.startsWith('U7b') && (V6_ONLY.test(name) || /zero console/.test(name)))) return;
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

const server = createServer({ appDir: APP, port: 0 });
const info = await server.listen();
const origin = `http://127.0.0.1:${info.port}`;
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await pinTheme(context, 'classic');
await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
const page = await context.newPage();
const errors = [];
const chartFetches = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  else if (VERBOSE) console.log(`   [${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('request', (r) => {
  if (/\/js\/views\/(v6\/)?chart\/|styles-chart\.css/.test(r.url())) chartFetches.push(r.url());
});
page.on('response', (r) => {
  if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
});
const ev = (fn, arg) => page.evaluate(fn, arg);
const until = (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });

try {
  // D64 (2.0.2): the classic chart view (views/chart/index.js, the Chart toggle, #perform-chart and its "Add chart…"
  // dialog) went with the classic Perform; its tests went with it. The v6 chart (v6.tests.mjs) covers the reading,
  // Edit chart (the same review: offers unticked, the size cap, PANIC clear), Lock, contrast and 44 px targets. Kept
  // here: the ?chart= boot switch and __rig.setChartView, now on the v6 Perform.
  const tab = () => ev(() => !!document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'));
  const boot = async (q) => {
    await page.goto(`${origin}/${q}`);
    await waitRigReady(page, { timeout: 30000 });
    const overlay = await page.$('#overlay-start:not([hidden])');
    if (overlay) await overlay.click();
    await until(() => !!window.__rig.views.v6 && !!window.__rig.views.edit, null, 20000);
    await page.waitForTimeout(500);
  };
  await T('?chart=1 at boot: charts on (the setting absent), the v6 Chart module in the sidebar', async () => {
    await boot('?chart=1');
    assert.equal(await ev(() => 'chartView' in window.__rig.store.get().settings), false, 'on = absent (D33)');
    await until(() => !!document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'), null, 20000);
  });

  await T('?chart=0 at boot: explicit off (false), no Chart module, nothing of the chart fetched', async () => {
    chartFetches.length = 0;
    await boot('?chart=0');
    assert.equal(await ev(() => window.__rig.store.get().settings.chartView), false, 'off = false (D33)');
    assert.equal(await tab(), false);
    assert.equal(await ev(() => window.__rig.views.v6.sidebar.modules.includes('chart')), false);
    assert.equal(await ev(() => window.__rig.views.chart), null);
    assert.deepEqual(chartFetches, [], 'explicit off: nothing of the chart');
  });

  await T('__rig.setChartView(true) brings the Chart module back; (false) takes it away again', async () => {
    await ev(() => window.__rig.setChartView(true));
    await until(() => !!document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'), null, 20000);
    assert.equal(await ev(() => 'chartView' in window.__rig.store.get().settings), false);
    await ev(() => window.__rig.setChartView(false));
    await until(() => !document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'));
    assert.equal(await ev(() => window.__rig.store.get().settings.chartView), false);
    await ev(() => window.__rig.setChartView(true)); // leave the default for the v6 part
  });

  await T('zero console.error, no HTTP ≥ 400', async () => {
    assert.deepEqual(errors, []);
  });

  // UI v6 U7b: the chart in the v6 layout (both flags on), its own context (v6.tests.mjs)
  if (!process.env.CHART_ONLY_TODAY) {
    await v6Tests({ T, browser, origin, ROOT, APP, createServer, assert, SHOTS });
  }
} finally {
  await context.close();
  await browser.close();
  await server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nchart: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
