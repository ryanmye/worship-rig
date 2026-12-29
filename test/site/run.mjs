#!/usr/bin/env node
// SITE2: checks for the project site (docs/site). Serves the folder on a free local port (no fixed port, so it can
// run next to the app's 8437 / 8438), then loads index.html and privacy.html in Chromium at 390×844, 820×1180 and
// 1440×900, light and dark, with and without reduced motion, and asserts:
//   - zero console errors / page errors, zero failed requests, no HTTP ≥ 400, no request to any other origin;
//   - no horizontal overflow (also with each feature tab open, at every width);
//   - the Download buttons point at releases/latest/download/Worship-Rig-arm64.dmg, the 1.1.2 link is there;
//   - the drone demo creates no AudioContext until a key is pressed, then exactly one;
//   - the widgets work by keyboard (tabs, scenes, sounds, transpose, FAQ, which file, the demo) with a focus ring;
//   - reduced motion: everything visible at once, no running animations;
//   - privacy.html's Plugins list says plugins can be added from a folder, with the warning (PLUGFOLDER).
//   node test/site/run.mjs [--shots <dir>] [--only index|privacy]
// Screenshots (full page, one per page × width × scheme, plus reduced motion at 1440) go to --shots, if given.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SITE = path.join(ROOT, 'docs/site');
const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const SHOTS = opt('--shots') ? path.resolve(opt('--shots')) : null;
const ONLY = opt('--only');
const { chromium } = createRequire(import.meta.url)('playwright');

const DMG = 'https://github.com/ryanmye/worship-rig/releases/latest/download/Worship-Rig-arm64.dmg';
const ZIP = 'https://github.com/ryanmye/worship-rig/releases/latest/download/Worship-Rig-arm64.zip';
const V112 = 'https://github.com/ryanmye/worship-rig/releases/tag/v1.1.2';
// INTEL (D93): a fixed release, not releases/latest: the Intel files join a release after it is out
const WINDOWS = /^https:\/\/github\.com\/ryanmye\/worship-rig\/releases\/download\/windows-[\w.-]+\/Worship-Rig-Windows-x64-alpha-setup\.exe$/;
const INTEL = /^https:\/\/github\.com\/ryanmye\/worship-rig\/releases\/download\/v2\.\d+\.\d+\/Worship-Rig-x64\.dmg$/;
const VIEWPORTS = [[390, 844], [820, 1180], [1440, 900]];
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

/** A tiny static server for docs/site on 127.0.0.1, port chosen by the OS. */
function serve() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    let p = path.normalize(decodeURIComponent(u.pathname));
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(SITE, p);
    if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

const fails = [];
let checks = 0;
const check = (cond, what) => {
  checks++;
  if (!cond) fails.push(what);
};

/** Count AudioContexts the page creates (before any page script runs). */
const COUNT_AUDIO = () => {
  window.__ac = 0;
  const Real = window.AudioContext;
  if (!Real) return;
  window.AudioContext = class extends Real {
    constructor(...a) {
      super(...a);
      window.__ac++;
    }
  };
  window.webkitAudioContext = window.AudioContext;
};

async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, innerHeight * 0.6);
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      scrollTo({ top: y, behavior: 'instant' });
      await new Promise((r) => setTimeout(r, 40));
    }
    scrollTo({ top: 0, behavior: 'instant' });
  });
  await page.waitForTimeout(900);
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth
  - document.documentElement.clientWidth);

async function run() {
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const pages = ['index', 'privacy'].filter((p) => !ONLY || p === ONLY);
  try {
    for (const name of pages) {
      for (const [w, h] of VIEWPORTS) {
        for (const scheme of ['light', 'dark']) {
          for (const motion of ['no-preference', 'reduce']) {
            const tag = `${name} ${w}×${h} ${scheme}${motion === 'reduce' ? ' reduced' : ''}`;
            const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme,
              reducedMotion: motion, deviceScaleFactor: 1 });
            await ctx.addInitScript(COUNT_AUDIO);
            const page = await ctx.newPage();
            const errors = [];
            page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
            page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
            page.on('requestfailed', (r) => errors.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
            page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });
            page.on('request', (r) => {
              const u = r.url();
              if (!u.startsWith(origin) && !u.startsWith('data:')) errors.push(`foreign request: ${u}`);
            });
            await page.goto(`${origin}/${name === 'index' ? '' : 'privacy.html'}`, { waitUntil: 'load' });
            await page.evaluate(() => document.fonts.ready);
            await scrollThrough(page);
            check((await overflow(page)) <= 0, `${tag}: horizontal overflow ${await overflow(page)} px`);

            if (name === 'index') {
              check(await page.getAttribute('#hero-download', 'href') === DMG, `${tag}: hero Download href`);
              check(await page.getAttribute('#download-dmg', 'href') === DMG, `${tag}: #download Download href`);
              const dl = await page.$$eval('a[href*="/releases/latest/download/"]', (as) => as.map((a) => a.href));
              check(dl.length >= 3 && dl.every((u) => u === DMG || u === ZIP), `${tag}: latest/download links ${dl}`);
              check(await page.$(`a[href="${V112}"]`) !== null, `${tag}: 1.1.2 link`);
              check(await page.evaluate(() => window.__ac) === 0, `${tag}: AudioContext before any click`);
              // Plugins is its own section, with Ambient inside it (#ambient is an old link)
              check(await page.$('main > #plugins > .wrap > .sec-head h2') !== null
                && await page.$('#plugins #ambient h3') !== null, `${tag}: the Plugins section holds Ambient`);
              const dead = await page.$$eval('a[href^="#"]', (as) => as.map((x) => x.getAttribute('href').slice(1))
                .filter((id) => !document.getElementById(id)));
              check(!dead.length, `${tag}: links to missing places: ${dead}`);
              // each feature tab, opened by click: still no overflow, and still no audio
              const tabs = await page.$$('[role="tab"]');
              for (const t of tabs) {
                await t.click();
                const id = await t.getAttribute('aria-controls');
                check(await page.isVisible(`#${id}`), `${tag}: panel ${id} visible after its tab`);
                const o = await overflow(page);
                check(o <= 0, `${tag}: overflow ${o} px with ${id} open`);
                if (SHOTS && motion === 'no-preference' && (w !== 820)) {
                  await page.waitForTimeout(600);
                  await (await page.$('#tour')).screenshot({ path: path.join(SHOTS, `tour-${id}-${w}-${scheme}.png`) });
                }
              }
              await tabs[0].click();
              check(await page.evaluate(() => window.__ac) === 0, `${tag}: AudioContext after tabs (no demo click)`);
              if (motion === 'reduce') {
                const hidden = await page.$$eval('.reveal', (els) => els
                  .filter((e) => getComputedStyle(e).opacity !== '1').length);
                check(hidden === 0, `${tag}: ${hidden} .reveal not shown under reduced motion`);
                const anims = await page.evaluate(() => document.getAnimations()
                  .filter((a) => a.playState === 'running').length);
                check(anims === 0, `${tag}: ${anims} running animations under reduced motion`);
              }
            }
            if (name === 'privacy') {
              // PLUGFOLDER (D66): folder plugins are for everyone, with a warning; no developer switch any more
              const pl = await page.$eval('#plugins + p + ul', (u) => u.textContent.replace(/\s+/g, ' '));
              check(/Plugins from a folder\./.test(pl) && /only add plugins you trust/.test(pl),
                `${tag}: privacy says plugins can be added from a folder, with the warning`);
              check(!/developer switch/.test(pl), `${tag}: privacy still says folder plugins need the developer switch`);
            }
            if (SHOTS && (motion === 'no-preference' || w === 1440)) {
              await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
              await page.waitForTimeout(200);
              const file = `${name}-${w}-${scheme}${motion === 'reduce' ? '-reduced' : ''}.png`;
              await page.screenshot({ path: path.join(SHOTS, file), fullPage: true });
              if (name === 'index' && motion === 'no-preference') {
                await page.screenshot({ path: path.join(SHOTS, `fold-${w}-${scheme}.png`) });
              }
            }
            if (name === 'index' && motion === 'no-preference' && scheme === 'light') await interact(page, tag, w);
            for (const e of errors) fails.push(`${tag}: ${e}`);
            await ctx.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
}

/** The widgets, by keyboard first, then the demo by mouse. */
async function interact(page, tag, w) {
  const ac = () => page.evaluate(() => window.__ac);
  const attr = (s, a) => page.getAttribute(s, a);
  const focusRing = () => page.evaluate(() => {
    const s = getComputedStyle(document.activeElement);
    return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
  });
  await page.reload({ waitUntil: 'load' }); // a fresh focus start for the skip link
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => document.activeElement?.classList.contains('skip')),
    `${tag}: first Tab is the skip link`);

  // tabs: arrows, Home, End
  await page.focus('#t-cue');
  await page.keyboard.press('ArrowRight');
  check(await page.isVisible('#p-ready') && await page.$eval('#p-ready img', (i) => i.decode().then(() => i.naturalWidth > 0)),
    `${tag}: ArrowRight selects Before Sunday, with its picture`);
  await page.keyboard.press('ArrowRight');
  check(await attr('#t-scenes', 'aria-selected') === 'true', `${tag}: ArrowRight again selects Scenes`);
  check(await page.evaluate(() => document.activeElement.id) === 't-scenes', `${tag}: ArrowRight moves focus`);
  check(await focusRing(), `${tag}: focus ring on a tab`);
  check(await page.isVisible('#p-scenes') && !(await page.isVisible('#p-cue')), `${tag}: Scenes panel shown alone`);
  // scenes by keyboard
  await page.focus('[data-scene="1"]');
  await page.keyboard.press('Enter');
  check(await attr('[data-scene="1"]', 'aria-pressed') === 'true', `${tag}: scene 2 by Enter`);
  check((await page.textContent('#scene-cap')).startsWith('Chorus'), `${tag}: scene caption follows`);
  await page.focus('#t-scenes');
  await page.keyboard.press('ArrowRight');
  await page.focus('#slot-plus');
  await page.keyboard.press('Space');
  check(await page.textContent('#slot-count') === '5 sounds', `${tag}: + adds a sound by Space`);
  check(await page.$$eval('.strip:not(.off)', (s) => s.length) === 5, `${tag}: five strips lit`);
  await page.focus('#t-16');
  await page.keyboard.press('ArrowRight');
  await page.focus('#tp-up');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  check(await page.textContent('#chart-key') === 'D', `${tag}: transpose +2 → key D`);
  check((await page.textContent('#chart-body .ch')).startsWith('D '), `${tag}: chords transposed`);
  await page.focus('#t-chart');
  await page.keyboard.press('End');
  check(await attr('#t-ipad', 'aria-selected') === 'true', `${tag}: End selects the last tab`);
  await page.keyboard.press('Home');
  check(await attr('#t-cue', 'aria-selected') === 'true', `${tag}: Home selects the first tab`);
  await page.keyboard.press('ArrowLeft');
  check(await attr('#t-ipad', 'aria-selected') === 'true', `${tag}: ArrowLeft wraps`);
  await page.keyboard.press('Home');

  // touch curve
  await page.click('#t-touch');
  await page.focus('[data-curve="heavy"]');
  await page.keyboard.press('Enter');
  check((await attr('#curve-line', 'd')).startsWith('M20 140 C 140'), `${tag}: Heavy curve by Enter`);
  await page.click('#t-cue');

  // FAQ: Enter opens a <details>
  await page.focus('#faq summary');
  await page.keyboard.press('Enter');
  check(await page.$eval('#faq details', (d) => d.open), `${tag}: FAQ opens by Enter`);
  await page.keyboard.press('Enter');
  check(!(await page.$eval('#faq details', (d) => d.open)), `${tag}: FAQ closes by Enter`);

  // which file: arrows move between the three radios
  await page.focus('[data-arch="arm"]');
  check(await focusRing(), `${tag}: focus ring on Which file`);
  await page.keyboard.press('ArrowRight');
  check(await attr('[data-arch="intel"]', 'aria-checked') === 'true', `${tag}: ArrowRight picks Intel`);
  check(await page.isVisible(`[data-for="intel"] a[href="${V112}"]`), `${tag}: Intel shows the 1.1.2 link`);
  check(await page.isVisible('#download-intel') && INTEL.test(await attr('#download-intel', 'href')),
    `${tag}: Intel shows its own download`);
  check(!(await page.isVisible('#download-dmg')), `${tag}: Intel hides the 2.0 button`);
  await page.keyboard.press('ArrowRight');
  check(await page.isVisible('#download-windows') && WINDOWS.test(await attr('#download-windows', 'href')),
    `${tag}: Windows shows its own download`);
  check(await page.isVisible('[data-for="windows"] a[href="https://github.com/ryanmye/worship-rig/issues/new"]'),
    `${tag}: Windows says where to report what doesn't work`);
  await page.keyboard.press('ArrowLeft');
  check(await page.isVisible('#download-intel'), `${tag}: ArrowLeft goes back one`);
  await page.keyboard.press('ArrowLeft');
  check(await page.isVisible('#download-dmg'), `${tag}: back to Apple Silicon`);

  // the demo: still silent, then a key by keyboard makes exactly one context
  check(await ac() === 0, `${tag}: no AudioContext before the demo is used`);
  await page.focus('#demo-keys [data-pc="7"]');
  await page.keyboard.press('Enter');
  check(await ac() === 1, `${tag}: one AudioContext after Enter on a demo key (got ${await ac()})`);
  check(await attr('#demo-keys [data-pc="7"]', 'aria-pressed') === 'true', `${tag}: G pressed`);
  check(await page.textContent('#demo-key') === 'G', `${tag}: demo shows G`);
  await page.click('#demo-keys [data-pc="2"]');
  check(await ac() === 1, `${tag}: a second key reuses the context`);
  check(await page.textContent('#demo-key') === 'D', `${tag}: demo shows D after a click`);
  await page.click('[data-sound="shimmer"]');
  check(await attr('[data-sound="shimmer"]', 'aria-pressed') === 'true', `${tag}: shimmer pad picked`);
  check((await page.textContent('#demo-state')).includes('Shimmer pad'), `${tag}: demo shows the sound`);
  check(await page.textContent('#demo-key') === 'D', `${tag}: key stays D on a sound change`);
  const state = await page.evaluate(() => document.querySelector('#demo').classList.contains('on'));
  check(state, `${tag}: demo is on`);
  await page.focus('#demo-stop');
  await page.keyboard.press('Enter');
  check(!(await page.evaluate(() => document.querySelector('#demo').classList.contains('on'))), `${tag}: Stop`);
  check(await page.isDisabled('#demo-stop'), `${tag}: Stop disabled when silent`);
  if (w === 1440) {
    await page.click('#demo-keys [data-pc="9"]');
    await page.waitForTimeout(400);
    const box = await page.$('#drone');
    if (SHOTS) await box.screenshot({ path: path.join(SHOTS, 'demo-playing-1440-light.png') });
    await page.click('#demo-stop');
  }
}

await run();
console.log(`[site] ${checks} checks, ${fails.length} failed${SHOTS ? ` · screenshots in ${SHOTS}` : ''}`);
for (const f of fails) console.log(`  FAIL ${f}`);
process.exit(fails.length ? 1 : 0);
