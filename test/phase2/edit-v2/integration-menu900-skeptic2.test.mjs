// menu900-skeptic round 2 (native/docs/reviews/menu900-skeptic.md "## Round 2"): the reviewer's proofs (R2-S1, R2-S2,
// the phone check), now the lane's fix tests, plus the fixes' own: the re-sort when the pointer leaves (R2-N4) keeps
// the scroll place and the focus (never <body>), Cancel clear of Use at 390 px (R2-N5), "Favorites are full" (R2-N1).
// Helpers copied from integration-menu900.
//   node test/phase2/edit-v2/run.mjs --only integration-menu900-skeptic2
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { chromium } from 'playwright';
import { ROOT } from './harness.mjs';
import { MIDI_PERMISSIONS, pinTheme } from '../../integration/lib.mjs';
import { CLASSIC_Q } from '../../classic-ui.mjs'; // classic screens: removed with the classic code (D64)

const require = createRequire(import.meta.url);
const { createServer } = require(path.join(ROOT, 'server.js'));

const N = 900;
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
/**
 * 300 pads, 520 in eight other categories, 75 with no group (their "(Sunday Keys)" makes no library, Ryan: My
 * Samples › Other, tagged "Sunday Keys"), 2 GarageBand imports (My Samples › Strings) and 3 of mine (tagged by folder).
 */
function makePacks(root) {
  const tone = path.join(root, '.tone.wav');
  fs.writeFileSync(tone, wav());
  for (let k = 0; k < N; k++) {
    const mine = k >= N - 5;
    const cat = k < 300 ? 'Pads' : CATS[k % CATS.length];
    const name = k >= N - 3 ? `Mine ${k}` : mine ? `Steinway ${k} (GarageBand)`
      : `${WORDS[k % WORDS.length]} ${cat.replace(/s$/, '')} ${k} (Sunday Keys)`;
    const slug = `sk-${String(k).padStart(4, '0')}`;
    fs.mkdirSync(path.join(root, slug, 'a'), { recursive: true });
    for (const note of ['C3', 'C5']) fs.linkSync(tone, path.join(root, slug, 'a', `${note}.wav`));
    const inst = { id: slug, name, ext: 'wav', layers: [{ dir: 'a', notes: ['C3', 'C5'] }], release: 0.3 };
    if (!mine && k < N - 80) inst.group = `Sunday Keys / ${cat}`;
    if (mine && k < N - 3) inst.group = 'Strings'; // the importer's plain group: a category of My Samples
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
  await page.goto(`${origin}/${ui6 ? '?ui6=1' : CLASSIC_Q}`, { timeout: 30000 });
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
const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));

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

// R2-S1: v6 chooser, a star on a tile past the first CHUNK (drawn by scrolling): the rebuild redraws only CHUNK tiles,
// so `tiles.scrollTop = at` is clamped (the place is lost), and an unstar whose tile goes back past the first CHUNK
// leaves the focus on <body>.
test('R2-S1: v6 chooser keeps the scroll place and the focus when a star is toggled deep in a lazy list',
  { timeout: 300000 }, async () => {
    const { context, page, until, ev } = await openApp(true);
    try {
      await page.waitForSelector('[data-testid="v6e-change"]', { timeout: 30000 });
      await page.click('[data-testid="v6e-change"]');
      await page.click('.v6e-ch-lib[data-lib="Sunday Keys"]');
      await page.click('.v6e-ch-cat[data-kind="cat\u0001Sunday Keys\u0001Pads"]');
      for (let k = 0; k < 6; k++) {
        await ev(() => { const t = document.querySelector('.v6e-ch-tiles'); t.scrollTop = t.scrollHeight; });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
      }
      await until(() => document.querySelectorAll('.v6e-ch-tile').length === 300);
      // the last tile in sight: star it
      const before = await ev(() => {
        const t = document.querySelector('.v6e-ch-tiles');
        const cells = [...t.querySelectorAll('.v6e-ch-tile')];
        const box = t.getBoundingClientRect();
        const vis = cells.filter((c) => {
          const r = c.getBoundingClientRect();
          return r.top >= box.top && r.bottom <= box.bottom;
        });
        return { scrollTop: t.scrollTop, value: vis.at(-1).dataset.value, index: cells.indexOf(vis.at(-1)) };
      });
      await page.click(`button.v6e-ch-star[data-star="${before.value}"]`);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
      const after = await ev(() => ({ scrollTop: document.querySelector('.v6e-ch-tiles').scrollTop,
        tiles: document.querySelectorAll('.v6e-ch-tile').length,
        focus: document.activeElement?.dataset?.star ?? document.activeElement?.tagName }));
      // unstar it from the top of the kind (it was moved first): its tile goes back to index ~before.index
      await ev(() => { document.querySelector('.v6e-ch-tiles').scrollTop = 0; });
      await page.click(`button.v6e-ch-star[data-star="${before.value}"]`);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
      const unstar = await ev(() => document.activeElement?.dataset?.star ?? document.activeElement?.tagName);
      assert.deepEqual({ scroll: Math.abs(after.scrollTop - before.scrollTop) < 200, focus: after.focus, unstar },
        { scroll: true, focus: before.value, unstar: before.value },
        JSON.stringify({ before, after, unstar }));

      // R2-N4: the star changed only itself (the next tile is where it was); the re-sort waits for the pointer
      assert.equal(await ev(() => window.__rig.store.get().settings?.favoriteInstruments), undefined, 'unstarred');
      // R2-S1 with the re-sort: star it deep down, the mouse leaves the tiles, the list re-sorts in place
      await ev(() => { const t = document.querySelector('.v6e-ch-tiles'); t.scrollTop = t.scrollHeight; });
      await frame(page);
      const deep = await ev(() => document.querySelector('.v6e-ch-tiles').scrollTop);
      await page.click(`button.v6e-ch-star[data-star="${before.value}"]`);
      const under = await ev((v) => {
        const cells = [...document.querySelectorAll('.v6e-ch-tile')];
        return cells.findIndex((c) => c.dataset.value === v);
      }, before.value);
      assert.equal(under, before.index, 'R2-N4: the starred tile stays under the pointer');
      await page.mouse.move(2, 2); // out of the tiles
      await frame(page);
      const resorted = await ev(() => ({ scrollTop: document.querySelector('.v6e-ch-tiles').scrollTop,
        tiles: document.querySelectorAll('.v6e-ch-tile').length,
        first: document.querySelector('.v6e-ch-tile')?.dataset.value,
        favs: document.querySelector('.v6e-ch-cat[data-kind="favs"] small')?.textContent,
        focus: document.activeElement?.dataset?.star ?? document.activeElement?.tagName }));
      assert.deepEqual(resorted, { scrollTop: deep, tiles: 300, first: before.value, favs: '1', focus: before.value },
        'R2-S1: re-sorted, every tile still drawn, the place and the focus kept');
      // unstar it from the top (index 0): the re-sort sends it back to ~299, still drawn, focused, no scroll jump
      await ev(() => { document.querySelector('.v6e-ch-tiles').scrollTop = 0; });
      await page.click(`button.v6e-ch-star[data-star="${before.value}"]`);
      await page.mouse.move(2, 2);
      await frame(page);
      const back = await ev((v) => ({ scrollTop: document.querySelector('.v6e-ch-tiles').scrollTop,
        index: [...document.querySelectorAll('.v6e-ch-tile')].findIndex((c) => c.dataset.value === v),
        focus: document.activeElement?.dataset?.star ?? document.activeElement?.tagName }), before.value);
      assert.deepEqual(back, { scrollTop: 0, index: before.index, focus: before.value }, 'unstarred: back in place');
      // the focus target gone (the only favourite unstarred in the Favorites kind): the search box, never <body>
      await page.click(`button.v6e-ch-star[data-star="${before.value}"]`);
      await page.mouse.move(2, 2);
      await frame(page);
      await page.click('.v6e-ch-cat[data-kind="favs"]');
      await page.click(`button.v6e-ch-star[data-star="${before.value}"]`);
      await page.mouse.move(2, 2);
      await frame(page);
      assert.deepEqual(await ev(() => ({ favs: !!document.querySelector('.v6e-ch-cat[data-kind="favs"]'),
        focus: document.activeElement?.dataset?.testid || document.activeElement?.tagName })),
      { favs: false, focus: 'v6e-ch-search' }, 'the Favorites kind went; the focus is in the search box');
    } finally {
      await context.close();
    }
  });

// R2-S2: H-v2 Edit menu, a star on a row deep in a category: the rebuild focuses the FIRST star with that value, the
// Favorites group's copy at the top, and focus() scrolls the menu there.
test('R2-S2: Edit menu keeps its scroll place when a star is toggled deep in a list', { timeout: 300000 }, async () => {
  const { context, page, until, ev } = await openApp(false);
  try {
    const chg = '#view-edit .ev2-slot-chg';
    const menu = '#view-edit .ev2-slot-menu';
    await page.waitForSelector(chg);
    await page.click(chg);
    await until((m) => document.querySelector(m)?.hidden === false, menu);
    await page.click(`${menu} .ev2-slot-mfold[data-fold="Sunday Keys"]`);
    await page.click(`${menu} .ev2-slot-mfold[data-fold="Sunday Keys\u0001Pads"]`);
    await page.click(`${menu} .ev2-slot-mmore`);
    const before = await ev((m) => {
      const el = document.querySelector(m);
      const stars = [...el.querySelectorAll('.ev2-slot-mlib .ev2-slot-mstar')];
      const s = stars[150];
      s.scrollIntoView({ block: 'center' });
      return { scrollTop: el.scrollTop, star: s.dataset.star };
    }, menu);
    await page.click(`${menu} .ev2-slot-mlib .ev2-slot-mstar[data-star="${before.star}"]`);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
    const after = await ev((m) => document.querySelector(m).scrollTop, menu);
    assert.ok(Math.abs(after - before.scrollTop) < 200, JSON.stringify({ before, after }));

    // R2-N4: the row stayed under the pointer; the mouse leaves the menu: re-sorted (the Favorites group on top, the
    // row first in Pads) with the scroll kept and the focus on the star in Pads, not the Favorites group's copy
    const inPads = (m) => [...document.querySelectorAll(`${m} .ev2-slot-mlib .ev2-slot-mstar`)]
      .map((x) => x.dataset.star);
    assert.equal((await ev(inPads, menu))[150], before.star, 'R2-N4: not moved yet');
    // (a pointer click leaves nothing focused in Edit, shell.js; hold the focus on that star as a keyboard would, so
    // the rebuild's restore is seen: it must pick this group's copy, not the Favorites group's at the top)
    await ev(([m, v]) => document.querySelector(`${m} .ev2-slot-mlib .ev2-slot-mstar[data-star="${v}"]`)
      .focus({ preventScroll: true }), [menu, before.star]);
    await page.mouse.move(2, 2);
    await frame(page);
    const resorted = await ev((m) => {
      const el = document.querySelector(m);
      const f = document.activeElement;
      return { scrollTop: el.scrollTop, favs: !!el.querySelector('.ev2-slot-mfavs'),
        focusInFavs: !!f?.closest('.ev2-slot-mfavs'), focus: f?.dataset?.star ?? f?.tagName };
    }, menu);
    assert.deepEqual(resorted, { scrollTop: before.scrollTop, favs: true, focusInFavs: false, focus: before.star });
    assert.equal((await ev(inPads, menu))[0], before.star, 'starred first in Pads');
    // R2-N1: with Favorites full, a star says so and changes nothing
    const full = Array.from({ length: 2000 }, (_, k) => `sampler:user:x${k}`);
    await ev((f) => window.__rig.store.set('settings.favoriteInstruments', f), full);
    await ev((m) => document.querySelectorAll(`${m} .ev2-slot-mlib .ev2-slot-mstar`)[5].scrollIntoView(), menu);
    const target = (await ev(inPads, menu))[5];
    await page.click(`${menu} .ev2-slot-mlib .ev2-slot-mstar[data-star="${target}"]`);
    await until(() => /Favorites are full/.test(document.querySelector('#toasts')?.textContent || ''));
    assert.equal(await ev((t) => window.__rig.store.get().settings.favoriteInstruments.includes(t), target), false);
    assert.equal(await page.getAttribute(`${menu} .ev2-slot-mlib .ev2-slot-mstar[data-star="${target}"]`,
      'aria-pressed'), 'false');
    await ev(() => window.__rig.store.set('settings.favoriteInstruments', null));
  } finally {
    await context.close();
  }
});

// R2 check: at a phone width (390 px, touch), a tile's name and source tag stay inside the tile and
// clear of the 44 px star; no sideways scroll in the tiles.
test('R2 check: phone width, names / tags ellipsize, never under the star; R2-N5: Cancel clear of Use',
  { timeout: 300000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await pinTheme(context, 'classic');
  await context.grantPermissions(MIDI_PERMISSIONS, { origin });
  const page = await context.newPage();
  const until = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  try {
    await page.goto(`${origin}/?ui6=1`, { timeout: 30000 });
    await until(() => !!(window.__rig && window.__rig.views));
    const overlay = await page.$('#overlay-start:not([hidden])');
    if (overlay) await overlay.click();
    await until((n) => (window.__rig.engine.listInstruments?.() || []).filter((x) => x.ref.id.startsWith('user:'))
      .length === n, N, 60000);
    await page.evaluate(() => window.__rig.ctx.setView('edit'));
    await page.evaluate(() => window.__rig.store.set('settings.favoriteInstruments', ['sampler:user:sk-0899']));
    await page.waitForSelector('[data-testid="v6e-change"]', { timeout: 30000 });
    await page.evaluate(() => document.querySelector('[data-testid="v6e-change"]').click());
    await page.waitForSelector('.v6e-ch-tile');
    await page.evaluate(() => document.querySelector('.v6e-ch-lib[data-lib="My Samples"]')?.click());
    await page.evaluate(() => document.querySelector('.v6e-ch-cat[data-kind^="cat\u0001My Samples"]')?.click());
    const r = await page.evaluate(() => {
      const bad = [];
      const tiles = document.querySelector('.v6e-ch-tiles');
      for (const c of [...document.querySelectorAll('.v6e-ch-cell')].slice(0, 30)) {
        const t = c.querySelector('.v6e-ch-tile').getBoundingClientRect();
        const s = c.querySelector('.v6e-ch-star')?.getBoundingClientRect();
        for (const el of c.querySelectorAll('.v6e-ch-tile b, .v6e-ch-tile small, .v6e-ch-src')) {
          const e = el.getBoundingClientRect();
          if (e.right > t.right + 0.5 || (s && e.right > s.left + 0.5 && e.top < s.bottom && e.bottom > s.top)) {
            bad.push(`${el.className || el.tagName} "${el.textContent}" ${e.left.toFixed(0)}–${e.right.toFixed(0)}`
              + ` tile ${t.right.toFixed(0)} star ${s?.left.toFixed(0)}`);
          }
        }
      }
      return { cells: document.querySelectorAll('.v6e-ch-cell').length,
        sideways: tiles.scrollWidth > tiles.clientWidth + 1,
        width: tiles.clientWidth, bad: bad.slice(0, 6),
        foot: [...document.querySelectorAll('[data-testid="v6e-chooser"] .v6e-ch-f button')].map((b) => {
          const q = b.getBoundingClientRect();
          return [b.textContent.trim(), Math.round(q.left), Math.round(q.right), Math.round(q.top),
            Math.round(q.bottom)];
        }) };
    });
    await page.screenshot({ path: path.join(path.dirname(new URL(import.meta.url).pathname), 'screenshots',
      'menu900-skeptic2-phone.png') });
    console.log('R2 phone footer', JSON.stringify(r.foot));
    assert.deepEqual({ sideways: r.sideways, bad: r.bad }, { sideways: false, bad: [] }, JSON.stringify(r));
    // R2-N5: the footer's buttons side by side, none over another ("Remove this sound…", Cancel, Use)
    const overlaps = [];
    for (let x = 0; x < r.foot.length; x++) {
      for (let y = x + 1; y < r.foot.length; y++) {
        const [a, b] = [r.foot[x], r.foot[y]];
        if (a[1] < b[2] && b[1] < a[2] && a[3] < b[4] && b[3] < a[4]) overlaps.push(`${a[0]} / ${b[0]}`);
      }
    }
    assert.ok(r.foot.length >= 3, JSON.stringify(r.foot));
    assert.deepEqual(overlaps, [], JSON.stringify(r.foot));
  } finally {
    await context.close();
  }
});
