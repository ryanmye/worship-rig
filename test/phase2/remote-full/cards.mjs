#!/usr/bin/env node
// PHONECARD (Rig 2.7, D92): a playing plugin's card in the full remote (app/remote/full/plugins.js, its tab in layout.js),
// against the real server and the fake Mac, with a small stand-in for the plugin (../remote/fake-plugin.mjs).
//   node test/phase2/remote-full/cards.mjs      (run.mjs runs it too)   SHOTS=<dir>: screenshots there
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import * as pw from 'playwright';
import { launch, skippedNote } from '../pw-browser.mjs';
import { findDevHost, killMacs, pairPage, sleep, startMac, until, watchPage } from './fake-mac.mjs';
import { ID } from '../remote/fake-plugin.mjs';

const SHOTS = process.env.SHOTS || '';
const results = [];
const T = async (name, fn) => {
  try {
    await fn();
    results.push(true);
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push(false);
    console.log(`  ✗ ${name}\n      ${String(err?.stack || err).split('\n').slice(0, 8).join('\n      ')}`);
  }
};
const bin = findDevHost();
if (!bin) {
  console.log('  - the cards SKIPPED: rig-remote-dev not built and no cmake');
  process.exit(0);
}
const browser = await launch(pw);
const mac = await startMac(bin);
const watched = [];
async function device(o = {}) {
  const ctx = await browser.newContext({ viewport: o.viewport || { width: 390, height: 844 }, hasTouch: true,
    isMobile: !o.laptop });
  const page = await ctx.newPage();
  watched.push(watchPage(page, o.name || 'phone'));
  const frames = [];
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => frames.push(String(f.payload)));
    ws.on('framesent', (f) => frames.push(`> ${f.payload}`));
  });
  await pairPage(page, mac, `http://127.0.0.1:${mac.port}`, { trusted: !!o.trusted });
  await until(() => page.evaluate(() => !!window.__remote.views), 20000, 'the views');
  return { ctx, page, frames };
}
const tid = (x) => `[data-testid="${x}"]`;
const visible = (page, q) => page.$eval(q, (e) => e.getClientRects().length > 0).catch(() => false);
const module = (page) => page.getAttribute(tid('rf'), 'data-module');
/** The card in one line: mood · words · buttons · level. */
const card = (page) => page.evaluate(() => [...document.querySelectorAll('.rfp-name, .rfp-words, .rfp-btn, .rfp-slide-t span:last-child')]
  .map((e) => e.textContent + (e.disabled ? ' (off)' : '')).join(' · '));
const waitCard = (page, want, ms = 3000) => until(async () => {
  const c = await card(page);
  return want instanceof RegExp ? want.test(c) : c === want;
}, ms, `the card ${want}`).catch(async (e) => { throw new Error(`${e.message}; it is “${await card(page)}”`); });
const inputs = () => mac.plug.got.splice(0).filter((x) => x.do !== 'open')
  .map((x) => [x.do, x.item, x.value, x.seen].filter((v) => v !== undefined).join(' '));
const shot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

try {
  mac.plug.set({ able: false });
  const { page, frames } = await device();

  await T('no plugin that plays: no tab, one question and its answer, plugins.js not loaded', async () => {
    assert.equal(await visible(page, tid('rf-tab-plugins')), false);
    const about = frames.filter((f) => /"t":"plugin|"plugins":\[/.test(f));
    assert.equal(about.length, 2, about.join('\n'));
    assert.deepEqual(mac.plug.got, []);
    const files = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
    assert.deepEqual(files.filter((f) => /full\/plugins\.js|plugin-card/.test(f)), []);
    // a Mac before 2.7 has no such message: `invalid`, and nothing else
    const old = await page.evaluate(() => window.__remote.transport.request({ t: 'plugin', do: 'nothing' }));
    assert.equal(old.error, 'invalid');
  });

  await T('it starts to play: the tab comes with its title and mark; the module opens the card at the Mac', async () => {
    mac.plug.set({ able: true, play: 'playing' });
    await until(() => visible(page, tid('rf-tab-plugins')), 3000, 'the tab');
    assert.equal(await page.textContent(`${tid('rf-tab-plugins')} .rf-tab-l`), 'Ambient');
    assert.equal(await page.getAttribute(tid('rf-tab-plugins'), 'data-play'), 'playing');
    assert.notEqual(await module(page), 'plugins', 'nothing moves the page by itself');
    assert.deepEqual(mac.plug.open, []);
    await page.click(tid('rf-tab-plugins'));
    await waitCard(page, 'Rain · Playing · Rain in Bm · Stop · 100 %');
    assert.deepEqual(mac.plug.open, [ID]);
    await shot(page, 'full-phone-dark');
  });

  await T('mood round the end, level, Stop and Start; a refusal comes back', async () => {
    mac.plug.got.splice(0);
    await page.click(tid('rfp-mood-prev'));
    assert.match(await card(page), /^Royal court/, 'drawn at once');
    await waitCard(page, /^Royal court · Playing · Royal court/);
    await page.click(tid('rfp-mood-next'));
    await waitCard(page, /^Rain · Playing · Rain/);
    const b = await page.locator(tid('rfp-pad')).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + 20);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 - b.width / 3, b.y + 20, { steps: 12 });
    await page.mouse.up();
    await until(() => mac.plug.st.pad < 0.6, 2000, 'the level');
    await waitCard(page, new RegExp(`· ${Math.round(mac.plug.st.pad * 100)} %$`));
    await page.click(tid('rfp-toggle'));
    await waitCard(page, /^Rain · Stopped · Start/);
    await page.click(tid('rfp-toggle'));
    await waitCard(page, /^Rain · Playing/);
    const got = inputs();
    assert.deepEqual(got.slice(0, 2).concat(got.slice(-2)),
      ['input mood royal-court', 'input mood rain', 'input toggle true', 'input toggle false']);
    mac.plug.set({ refuse: true });
    // drawn at once, and taken back: the refusal can be here before a second look at the page
    await page.evaluate((sel) => {
      window.__drew = [];
      const el = document.querySelector(sel).parentElement;
      new MutationObserver(() => window.__drew.push(el.textContent)).observe(el, { childList: true, subtree: true, characterData: true });
    }, tid('rfp-mood-next'));
    await page.click(tid('rfp-mood-next'));
    await until(() => page.evaluate(() => window.__drew.some((x) => x.includes('Morning'))), 2000, 'drawn at once');
    await waitCard(page, /^Rain/);
    mac.plug.set({ refuse: false, pad: 1 });
  });

  await T('LEAN (D95): 48 moods: the phone’s own list lies over the name; what it picks is pressed once', async () => {
    const few = mac.plug.st.moods;
    const many = ['Rain', ...Array.from({ length: 47 }, (_, i) => `Mood ${i + 2}`)];
    try {
      assert.equal(await page.locator(tid('rfp-mood-list')).count(), 0, 'five need none');
      mac.plug.set({ moods: many });
      await until(() => page.locator(tid('rfp-mood-list')).count(), 3000, 'the list');
      inputs();
      const box = await page.locator(tid('rfp-mood-list')).boundingBox();
      assert.ok(box.height >= 44 && box.width >= 100, JSON.stringify(box));
      assert.equal(await page.$eval(tid('rfp-mood-list'), (e) => `${e.options.length} ${e.selectedOptions[0].text}`), '48 Rain');
      await page.selectOption(tid('rfp-mood-list'), { label: 'Mood 40' });
      assert.match(await card(page), /^Mood 40/, 'drawn at once');
      await waitCard(page, /^Mood 40 · Playing · Mood 40/);
      await page.click(tid('rfp-mood-next'));
      await waitCard(page, /^Mood 41 · Playing · Mood 41/);
      assert.deepEqual(inputs(), ['input mood mood-40', 'input mood mood-41']);
      assert.equal(await page.$eval(tid('rfp-mood-list'), (e) => e.selectedOptions[0].text), 'Mood 41');
    } finally {
      mac.plug.set({ moods: few, mood: 'rain' }); // as it was, for the tests after this one
    }
    await waitCard(page, /^Rain · Playing/);
  });

  await T('paused, not running with Start, PANIC and the header stay; the tab keeps the mark', async () => {
    mac.plug.set({ play: 'paused' });
    await waitCard(page, /Paused while you play/);
    assert.equal(await page.getAttribute(tid('rf-tab-plugins'), 'data-play'), 'paused');
    mac.plug.set({ state: 'stopped', play: 'stopped', canStart: true });
    await waitCard(page, 'Ambient isn’t running · Start');
    assert.equal(await visible(page, tid('rf-panic')), true);
    await page.click(tid('rfp-start'));
    await waitCard(page, 'Rain · Stopped · Start · 100 %');
    mac.plug.set({ play: 'playing' });
    await page.click(tid('rf-tab-play'));
    await until(() => mac.plug.open.length === 0, 2000, 'closed at the Mac');
    await page.click(tid('rf-tab-plugins'));
    await waitCard(page, /^Rain · Playing/);
  });

  await T('the Mac locked: a Control phone’s card is off and a made-up press is refused; Full access works', async () => {
    const full = await device({ trusted: true, viewport: { width: 820, height: 1180 }, name: 'ipad' });
    await full.page.click(tid('rf-rail-plugins'));
    await waitCard(full.page, /^Rain · Playing/);
    await shot(full.page, 'full-ipad-dark');
    mac.store.set('settings.performLock', true);
    await waitCard(page, 'Rain · The Mac is locked: only PANIC works from here. · Stop (off) · 100 %');
    mac.plug.got.splice(0);
    const r = await page.evaluate((id) => window.__remote.transport.request({ t: 'plugin', do: 'input', plugin: id,
      item: 'toggle' }), ID);
    assert.equal(r.error, 'locked');
    await sleep(150);
    assert.deepEqual(inputs(), []);
    await full.page.click(tid('rfp-mood-next'));
    await waitCard(full.page, /^Morning · Playing · Morning/);
    assert.deepEqual(inputs(), ['input mood morning']);
    mac.store.set('settings.performLock', false);
    await waitCard(page, /^Morning · Playing · Morning in Bm · Stop · /);
    // the light theme, on both
    for (const [p, name] of [[page, 'full-phone-light'], [full.page, 'full-ipad-light']]) {
      await p.evaluate(() => window.__remote.store.set('settings.theme', 'sanctuary-day'));
      await until(() => p.evaluate(() => document.documentElement.dataset.mode === 'light'), 5000, 'light');
      await sleep(300);
      await shot(p, name);
    }
    await full.ctx.close();
  });

  await T('a reload comes back to the card; targets ≥ 44 px, nothing over the edge (3 sizes)', async () => {
    await page.reload();
    await until(() => module(page).then((x) => x === 'plugins').catch(() => false), 20000, 'the module');
    await waitCard(page, /^Morning · Playing/, 8000);
    for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await sleep(150);
      const bad = await page.evaluate(() => {
        const out = [];
        for (const e of document.querySelectorAll('.rfp button, .rfp input, .rf-tab')) {
          const r = e.getBoundingClientRect();
          if (!r.width) continue;
          if (r.height < 43.5 || r.width < 43.5) out.push(`${e.textContent}: ${r.width} × ${r.height}`);
          if (r.left < -0.5 || r.right > innerWidth + 0.5) out.push(`${e.textContent} over the edge`);
          if (e.scrollWidth > e.clientWidth + 1 && !e.matches('input')) out.push(`${e.textContent} is cut`);
        }
        return out;
      });
      assert.deepEqual(bad, [], `${width}x${height}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
  });

  await T('removed on the Mac: back to Play, no tab; the end is told once and then nothing', async () => {
    mac.plug.set({ able: false, play: 'stopped' });
    await until(() => module(page).then((x) => x === 'play'), 3000, 'Play');
    assert.equal(await visible(page, tid('rf-tab-plugins')), false);
    await until(() => mac.plug.open.length === 0, 2000, 'closed');
    await sleep(200);
    frames.splice(0);
    mac.plug.set({ mood: 'night' });
    mac.plug.set({ mood: 'rain' });
    await sleep(300);
    assert.deepEqual(frames.filter((f) => f.includes('"plugins"')), []);
  });

  await T('asleep, then no connection: the card says which, and presses nothing', async () => {
    mac.plug.set({ able: true, play: 'playing' });
    await page.click(tid('rf-tab-plugins'));
    await waitCard(page, /^Rain · Playing/);
    mac.plug.set({ asleep: true });
    await waitCard(page, 'Rain · The Mac is asleep. · Stop (off) · 100 %');
    mac.plug.set({ asleep: false });
    await waitCard(page, /^Rain · Playing/);
    watched[0].allow = /WebSocket|ERR_|Failed to load/;
    killMacs();
    await waitCard(page, 'Rain · No connection to the Mac. What plays there may still be playing. · Stop (off) · 100 %');
    assert.equal(await visible(page, tid('rf-panel-plugins')), true);
    await shot(page, 'full-phone-no-connection');
  });

  await T('no page errors, no refused publish', () => {
    assert.deepEqual(watched.flatMap((w) => [...w.errors, ...w.bad]), []);
    assert.deepEqual(mac.errors, []);
  });
} finally {
  await browser.close();
  await mac.stop();
}
const failed = results.filter((r) => !r).length;
console.log(`\nremote-full cards: ${results.length - failed}/${results.length} passed${skippedNote()}`);
process.exit(failed ? 1 : 0);
