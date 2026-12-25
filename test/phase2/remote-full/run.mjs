#!/usr/bin/env node
// Full remote, end to end (D49; native/docs/lanes/REMOTE-FULL.md §6 "Playwright, fake Mac", §9 steps 4–7):
//   node test/phase2/remote-full/run.mjs
// The real native server (rig-remote-dev --v2 --static app: the hidden v2 switch with the static route) between
// Playwright Chromium pages loading the full page from it and a fake Mac (fake-mac.mjs: app/js/remote-host.js over a
// real store and the real controller, the real instrument list, the Mac's Revert snapshot).
// Page core (steps 4–5): `/` detects and goes to /full/ with the code; pairing → Control; full access with the check
// number; Next reaches the Mac; Control under the Mac's Lock: only PANIC; a reload's PANIC; /basic/; Remove.
// Views and layouts (steps 6–7), on a phone (390 × 844), a laptop (1440 × 900) and a Control phone: the module
// switcher (every module shows its region); Perform (a strip's ON tile, the play bar's Next); Edit down to an EQ band
// (phone friendly subset, More…); a chart imported from a file; notes typed; the Lock overlay; Control sees
// view-only; Revert from the remote; "Edited from"; laptop rail and shortcuts; the friendly / Mac-only selectors
// still match the real views; the spy pass (no controller / engine member a view reads is missing but the
// feature-detected ones). Every edit is checked on the Mac's store. Zero console errors, no HTTP ≥ 400.
// WebKit: RIG_PW_BROWSER=webkit (§9 step 10, CI's remote-webkit job on macOS) runs the whole suite on WebKit; the
// one Chromium-only part (S3's node and listener counts, CDP Memory.getDOMCounters) prints a SKIP line there
// (../pw-browser.mjs). Under Chromium a WebKit smoke case still runs at the end when PLAYWRIGHT_BROWSERS_PATH has it.
// Browsers: PLAYWRIGHT_BROWSERS_PATH (the cloud box: /home/claude/pw).
// RF_PHONE_UA: the phone pages' User-Agent (CI 46354327471: on the macOS WebKit runner a phone's default name is
// "Mac", which the store keeps as "Mac (remote)"; RF_PHONE_UA='… (Macintosh; …)' gets that name under Chromium).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {
  APP, BASIC, sleep, until, findDevHost, realInstruments, startMac, watchPage, pairPage, paceNav, setTest,
  diagnosticsFor, tapPage, killMacs, startDropper,
} from './fake-mac.mjs';
import {
  FRIENDLY_HIDDEN, MAC_ONLY_HIDDEN, PHONE_HIDDEN, CONTROL_HIDDEN, CONTROL_ONLY_HIDDEN,
} from '../../../app/remote/full/layout.js';
import { ENGINE_DETECTED, CONTROLLER_DETECTED } from '../../../app/remote/full/views.js';
import { createWatchdog } from '../watchdog.mjs';
import { launch as launchBrowser, skip, skippedNote, IS_CHROMIUM, IS_WEBKIT, BROWSER } from '../pw-browser.mjs';
import { RETRY_MS } from '../../../app/remote/full/boot.js';
import { authorName } from '../../../app/js/store.js';

const VERBOSE = !!process.env.VERBOSE;
const results = [];
// a wait that never ends says where it waits, and the run fails (watchdog.mjs)
const dog = createWatchdog({ suite: 'remote-full', more: () => diagnosticsFor(testNow), kill: () => killMacs() });
const launch = async (p, o) => dog.browser(await launchBrowser(p, o));
let testNow = '';
// RF_ONLY: a regex of test names (the ones that pair and connect are needed too), for a lane's own checks
const ONLY = process.env.RF_ONLY ? new RegExp(process.env.RF_ONLY) : null;
const T = async (name, fn) => {
  if (ONLY && !ONLY.test(name)) return;
  const t0 = Date.now();
  setTest(name);
  testNow = name;
  dog.step(name);
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ name, ok: false, err });
    const stack = String(err && err.stack ? err.stack : err).split('\n').slice(0, 10);
    console.log(`  ✗ ${name}\n      ${stack.join('\n      ')}`);
    // REDPL8 (skeptic R1-5): what the pages and the fake Mac saw during this test (fake-mac.mjs diagnosticsFor)
    console.log(`      ${diagnosticsFor(name).join('\n      ')}`);
  } finally {
    dog.step(null);
  }
};

let pw = null;
try {
  pw = await import('playwright');
} catch {
  pw = null;
}
const bin = pw ? findDevHost() : null;
if (!bin) {
  console.log(`  - SKIPPED: ${pw ? 'rig-remote-dev not built and no cmake' : 'no playwright'}`);
  console.log('\nremote-full: 0/0 passed (skipped)');
  process.exit(0);
}
const instruments = await realInstruments();
const mac = await startMac(bin, { instruments });
const browser = await launch(pw);
console.log(`  (browser: ${BROWSER} ${browser.version()})`);
const origin = `http://127.0.0.1:${mac.port}`;
const watched = [];
const pairPosts = [];
const PHONE_UA = process.env.RF_PHONE_UA || '';
async function newPage(viewport, phone) {
  const ctx = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone, acceptDownloads: true,
    ...(phone && PHONE_UA ? { userAgent: PHONE_UA } : {}) });
  const page = await ctx.newPage();
  const tag = `${viewport.width}#${watched.length}`;
  watched.push(watchPage(page, tag));
  await tapPage(page, tag); // REDPL8 diagnostics
  return page;
}
const page = await newPage({ width: 390, height: 844 }, true);
page.on('request', (r) => {
  if (r.url().endsWith('/api/pair')) pairPosts.push(r.url());
});
const tid = (id) => `[data-testid="${id}"]`;
const text = (id, p = page) => p.textContent(tid(id));
const curName = () => mac.store.currentSong().name;
const curId = () => mac.store.get().settings.currentSongId;
/** D56: the page's "Update it live?" for a chart edit of the song on the Mac's screen: its words, then Update. */
const LIVE_TEXT = 'This song is on the Mac’s screen now. Update it live?';
async function updateLive(p, answer = 'update') {
  await until(() => p.locator('[data-testid="rf-live"]').isVisible(), 4000, '“Update it live?” on the phone');
  assert.equal(await p.textContent('[data-testid="rf-live-text"]'), LIVE_TEXT);
  await p.click(`[data-testid="rf-live-${answer}"]`);
  await until(async () => !(await p.locator('[data-testid="rf-live"]').isVisible()), 2000, 'the question goes');
}
const select = (p, m) => p.evaluate((m) => window.__remote.layout.select(m), m);
const viewsUp = (p) => until(() => p.evaluate(() => !!(window.__remote && window.__remote.views)).catch(() => false),
  20000, 'the views'); // (a reload in between: asked again)
const visible = (p, sel) => p.locator(sel).first().isVisible();
const flush = (p) => p.evaluate(() => window.__remote.store.flushOut());
/** The shortcut modifier the page uses here (layout.js: ⌘ on Apple, Ctrl elsewhere; Playwright's Chromium on Linux). */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const T_CHECK = 2500; // transport.js T.CHECK_MS
/** Screenshots (not committed): views review S6's landscape sizes. */
const SHOTS = process.env.RF_SHOTS || '/tmp/remote-full-shots';
fs.mkdirSync(SHOTS, { recursive: true });
/** A port free now (a Mac restarted on the same address, S5). */
const freePort = () => new Promise((res) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => res(port));
  });
});
const blurAll = (p) => p.evaluate(() => document.activeElement && document.activeElement.blur());
const panics = () => mac.actions.filter((a) => a === 'panic').length;
/** Background then foreground, as a phone switching apps (document.visibilityState + visibilitychange). */
async function backAndForth(p) {
  for (const state of ['hidden', 'visible']) {
    await p.evaluate((st) => {
      Object.defineProperty(document, 'visibilityState', { value: st, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await sleep(150);
  }
}
/** The first instrument of the Mac's current song (its Edit tab has every category). */
const firstSlot = () => mac.store.currentSong().patch.slots.findIndex((x) => x && x.instrument);

try {
  // ======================================================================== page core (steps 4–5)
  await T('`/` detects a current browser and goes to /full/ with the code; the page pairs with it, is Control and '
    + 'shows the Mac’s song from the snapshot', async () => {
    const { code } = await mac.info();
    await paceNav();
    await page.goto(`${origin}/#p=${code}`);
    await page.waitForURL(/\/full\//);
    await until(() => text('rf-tier').then((t) => t === 'Control'), 8000, 'Control');
    assert.equal(new URL(page.url()).hash, '', 'the code left the address bar');
    await select(page, 'device');
    await until(() => text('rf-song').then((t) => t === curName()), 5000, 'the song');
    assert.equal(await text('rf-conn'), 'Connected');
    const r = await page.evaluate(() => {
      const { store, engine, transport } = window.__remote;
      return { songs: Object.keys(store.get().songs).length, seq: store.seq, inst: engine.listInstruments().length,
        device: transport.device };
    });
    assert.equal(r.songs, Object.keys(mac.store.get().songs).length);
    assert.equal(r.inst, instruments.length, 'the Mac’s instrument list came with the snapshot');
    assert.equal(r.device, 'd1');
    assert.equal(pairPosts.length, 1);
  });

  await T('Control: an edit is refused on the page (nothing sent), Next is a D34 command', async () => {
    const id = curId();
    const ok = await page.evaluate((id) => window.__remote.store.set(`songs.${id}.name`, 'From the phone'), id);
    assert.equal(ok, false);
    await until(() => text('rf-toast').then((t) => /full access/.test(t)), 2000, 'the toast');
    assert.notEqual(mac.store.getSong(id).name, 'From the phone');
  });

  await T('ask for full access: the check number on the page is the one Settings shows; Allow with it → Full access',
    async () => {
      await page.click(tid('rf-trust'));
      const shown = await until(async () => {
        const t = await text('rf-check');
        const m = /Check number (\d+)/.exec(t || '');
        return m && Number(m[1]);
      }, 4000, 'the check number');
      const info = await mac.info();
      assert.equal(info.pending.check, shown);
      assert.equal(info.pending.device, 'd1');
      await mac.allow('d1', shown);
      await until(() => text('rf-tier').then((t) => t === 'Full access'), 4000, 'Full access');
      assert.equal(await page.isVisible(tid('rf-check')), false);
      assert.equal(await page.isVisible(tid('rf-lock-btn')), true, 'trusted: Lock / Unlock in the header');
    });

  await T('Next (trusted) reaches the Mac’s controller; the patch brings the new song back to the page', async () => {
    const before = curId();
    const seq0 = await page.evaluate(() => window.__remote.store.seq);
    await page.click(tid('rf-next'));
    await until(() => curId() !== before, 5000, 'the Mac switched');
    const name = curName();
    await until(() => text('rf-song').then((t) => t === name), 5000, `the page shows ${name}`);
    const seq1 = await page.evaluate(() => window.__remote.store.seq);
    assert.ok(seq1 > seq0, `patches applied (${seq0} → ${seq1})`);
    const id = curId();
    await page.evaluate((id) => window.__remote.store.set(`songs.${id}.notes`, 'Capo 2'), id);
    await until(() => mac.store.getSong(id).notes === 'Capo 2', 3000, 'the note on the Mac');
  });

  // ======================================================================== views and layouts (steps 6–7): phone
  await T('phone: the views mount; each module of the switcher shows its region and only it', async () => {
    await viewsUp(page);
    assert.equal(await page.getAttribute(tid('rf'), 'data-layout'), 'phone');
    const expect = {
      play: ['v6-songbar', 'v6-strips', 'rf-playbar'], setlist: ['v6-setlist-mod'], chart: ['v6-chart-add'],
      edit: ['v6e-sentence'], drone: ['v6-drone'], click: ['v6-metro'], notes: ['rf-panel-notes'],
      record: ['rf-panel-record'], settings: ['rf-panel-settings'], device: ['rf-main'],
    };
    const hiddenIn = { play: ['v6-right', 'v6-left'], setlist: ['v6-songbar', 'v6-strips'], edit: ['v6-songbar'],
      notes: ['v6-songbar'] };
    for (const [m, ids] of Object.entries(expect)) {
      // the phone's way in: a tab, or More then the item
      if (await visible(page, tid(`rf-tab-${m}`))) await page.click(tid(`rf-tab-${m}`));
      else {
        await page.click(tid('rf-tab-more'));
        await page.click(tid(`rf-more-${m}`));
      }
      await until(() => page.getAttribute(tid('rf'), 'data-module').then((x) => x === m), 3000, `module ${m}`);
      for (const id of ids) {
        await until(() => visible(page, tid(id)), 3000, `${m}: ${id} shown`);
      }
      for (const id of hiddenIn[m] || []) assert.equal(await visible(page, tid(id)), false, `${m}: ${id} hidden`);
    }
    assert.equal(await visible(page, tid('rf-panic')), true, 'PANIC pinned');
  });

  await T('phone Perform: the play bar’s Next and a strip’s ON tile reach the Mac', async () => {
    await page.click(tid('rf-tab-play'));
    const before = curId();
    await page.click(tid('rf-play-next'));
    await until(() => curId() !== before, 5000, 'the Mac switched');
    await until(() => text('v6-song-name').then((t) => t.trim() === curName()), 4000, 'the song bar follows');
    const id = curId();
    const i = mac.store.getSong(id).patch.slots.findIndex((s) => s && s.instrument);
    // what the Mac plays: a snapshot playing takes the move on top of it (D26.1), the song itself otherwise
    const muted = () => !!mac.ctl.scenes.view(mac.store.getSong(id)).patch.slots[i].muted;
    const muted0 = muted();
    await page.locator(tid(`v6-on-${i}`)).scrollIntoViewIfNeeded();
    await page.click(tid(`v6-on-${i}`));
    await until(() => muted() !== muted0, 3000, 'the strip’s mute on the Mac');
    await page.click(tid(`v6-on-${i}`));
    await until(() => muted() === muted0, 3000, 'and back');
  });

  await T('TAPGO phone Setlist: a tap cues on the Mac (D6 default); with the Mac’s “Play it at once” it switches the '
    + 'Mac at once (cueSong, then go), no cue left', async () => {
    const open = async () => {
      if (await visible(page, tid('rf-tab-setlist'))) await page.click(tid('rf-tab-setlist'));
      else {
        await page.click(tid('rf-tab-more'));
        await page.click(tid('rf-more-setlist'));
      }
      await until(() => visible(page, tid('v6-setlist-mod')), 3000, 'the Setlist module');
    };
    await open();
    const ids = mac.store.navIds();
    const pick = () => {
      const at = mac.store.currentIndex();
      return at + 1 < ids.length ? at + 1 : at - 1;
    };
    const i = pick();
    await page.click(tid(`v6-sl-${i}`));
    await until(() => !!mac.ctl.status.cue && mac.ctl.status.cue.index === i, 5000, 'cued on the Mac');
    assert.notEqual(mac.store.currentIndex(), i, 'cue mode: the Mac keeps its song');
    await page.click(tid(`v6-sl-${i}`)); // the cued one again: un-cued
    await until(() => !mac.ctl.status.cue, 5000, 'un-cued');
    mac.store.set('settings.songTapAction', 'switch');
    await until(() => page.evaluate(() => window.__remote.store.get().settings.songTapAction === 'switch'), 5000,
      'the setting reaches the page');
    const j = pick();
    await page.click(tid(`v6-sl-${j}`));
    await until(() => mac.store.currentIndex() === j, 8000, 'the Mac switched at once');
    await until(() => !mac.ctl.status.cue && !mac.ctl.status.go, 5000, 'no cue left');
    mac.store.set('settings.songTapAction', null);
    await until(() => page.evaluate(() => !('songTapAction' in window.__remote.store.get().settings)), 5000,
      'back to cue on the page');
  });

  await T('NEXTSONG phone: the next song by name with its sign, one place down and skipped from the phone', async () => {
    const sl = () => mac.store.currentSetlist();
    const was = { ids: [...mac.store.navIds()], id: sl()?.id, song: curId() };
    if (!was.id) mac.store.addSetlist('Phone set', was.ids, { select: true });
    const list = [...sl().songIds];
    await mac.ctl.selectSong(list[0], { index: 0 });
    await page.click(tid('rf-tab-play'));
    const nm = (i) => mac.store.getSong(sl().songIds[i]).name;
    const says = () => page.evaluate(() => document.querySelector('[data-testid="rf-play-at"]').textContent);
    await until(async () => (await says()).includes(`next: ${nm(1)}`), 5000, 'the next song');
    assert.ok(await page.evaluate(() => !!document.querySelector('[data-testid="rf-play-next"]').dataset.load));
    if (await visible(page, tid('rf-tab-setlist'))) await page.click(tid('rf-tab-setlist'));
    else {
      await page.click(tid('rf-tab-more'));
      await page.click(tid('rf-more-setlist'));
    }
    await until(() => visible(page, tid('v6-setlist-mod')), 3000, 'the Setlist module');
    const seen = await page.evaluate(() => {
      const l = document.querySelector('.v6-slist').getBoundingClientRect();
      return [...document.querySelectorAll('.v6-sl')].filter((x) => x.getBoundingClientRect().bottom <= l.bottom + 1).length;
    });
    assert.ok(seen >= 3, `the song and the next two are seen on a phone (${seen})`);
    await page.screenshot({ path: `${SHOTS}/nextsong-phone-list.png` });
    await page.click(tid('v6-sl-add'));
    await page.click(tid('v6-add-order'));
    await until(() => page.evaluate(() => {
      const r = document.querySelector('[data-testid="v6-order"]')?.getBoundingClientRect();
      return !!r && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
    }), 3000, 'the list, whole, on the phone');
    await page.screenshot({ path: `${SHOTS}/nextsong-phone.png` });
    await page.focus(`${tid('v6-order-1')} .v6-order-grip`);
    await page.keyboard.press('ArrowDown');
    await until(() => sl().songIds[1] === list[2], 5000, 'moved on the Mac');
    await page.click(`${tid('v6-order-1')} .v6-order-pick`);
    await page.click(tid('v6-order-skip'));
    await until(() => (sl().skip || [])[0] === 1, 5000, 'skipped on the Mac');
    // SETS (D102): a key for this place, and Undo
    await page.click(tid('v6-order-key'));
    await page.click(`${tid('v6-order-keys')} [data-pc="7"]`);
    await until(() => sl().keys?.[0]?.at === 1 && sl().keys[0].hearIn === 7, 5000, 'the key on the Mac');
    await page.click(tid('v6-order-key'));
    await page.click(tid('v6-order-undo'));
    await until(() => !sl().keys, 5000, 'taken back on the Mac');
    await page.keyboard.press('Escape');
    const go = () => page.evaluate(() => document.querySelector('[data-testid="v6-go"]')?.textContent);
    await until(async () => (await go())?.includes(nm(2)), 10000, 'GO names the one after it').catch(async (e) => {
      throw new Error(`${e.message}: ${nm(2)}; it says “${await go()}”, the phone has ${await page.evaluate(() => JSON.stringify(
        [window.__rig?.store?.currentSetlist?.()?.skip, window.__rig?.store?.currentIndex?.()]))}`);
    });
    mac.store.setSkip(sl().id, 1, false);
    mac.store.moveSong(sl().id, 1, 2);
    assert.deepEqual(sl().songIds, list);
    // the set and the song of before: later tests step on from there
    if (!was.id) mac.store.deleteSetlist(sl().id);
    await mac.ctl.selectSong(was.song);
    await until(() => curId() === was.song, 5000, 'the song of before');
  });

  await T('CHECK phone: the Mac’s list in words, only the harmless button; a finding goes as it is put right', async () => {
    const id = curId();
    const was = mac.store.getSong(id).patch.fx.master.volume;
    mac.store.set(`songs.${id}.patch.fx.master.volume`, 0);
    if (await visible(page, tid('rf-tab-setlist'))) await page.click(tid('rf-tab-setlist'));
    else {
      await page.click(tid('rf-tab-more'));
      await page.click(tid('rf-more-setlist'));
    }
    await until(() => visible(page, tid('v6-sl-add')), 3000, 'the Setlist module');
    await page.click(tid('v6-sl-add'));
    await page.click(tid('v6-add-order'));
    await page.click(tid('v6-order-check'));
    const row = () => page.evaluate(() => document.querySelector('[data-testid="v6-check-list"] [data-id="master"]')?.textContent || '');
    await until(async () => (await row()).includes(mac.store.getSong(id).name), 6000, 'the volume, with the song’s name');
    const r = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="v6-check"]').getBoundingClientRect();
      const p = document.querySelector('.rf-panic').getBoundingClientRect();
      return { fixes: [...document.querySelectorAll('[data-testid="v6-check"] [data-fix]')].map((b) => b.dataset.fix).filter((x) => x !== 'restart'),
        fits: d.left >= 0 && d.right <= innerWidth && d.bottom <= innerHeight,
        panic: !!document.elementFromPoint(p.x + 9, p.y + 9)?.closest('.rf-panic') };
    });
    assert.deepEqual(r, { fixes: [], fits: true, panic: true });
    await page.screenshot({ path: `${SHOTS}/check-phone.png` });
    mac.store.set(`songs.${id}.patch.fx.master.volume`, was);
    await until(async () => !(await row()), 6000, 'gone once it is right');
    await page.click(tid('v6-check-done'));
    await page.click(tid('rf-tab-play'));
  });

  await T('phone Edit: friendly subset first, More… for the whole panel; an EQ band edited lands on the Mac',
    async () => {
      await page.click(tid('rf-tab-edit'));
      await page.click(tid(`v6e-tab-slot-${firstSlot()}`));
      await until(() => visible(page, tid('v6e-cat-sound')), 3000, 'Sound');
      assert.equal(await visible(page, tid('v6e-cat-eq')), false, 'Tone EQ waits for More…');
      assert.equal(await visible(page, tid('rf-edit-more')), true);
      await page.click(tid('rf-edit-more'));
      await until(() => visible(page, tid('v6e-cat-eq')), 3000, 'More… shows Tone EQ');
      await page.click(tid('v6e-cat-eq'));
      const db = page.locator('.eqk tr[data-k="1"] input[data-f="db"]');
      await db.waitFor({ state: 'visible', timeout: 4000 });
      const id = curId();
      const i = firstSlot();
      const eqOf = () => JSON.stringify(mac.store.getSong(id).patch.slots[i].eq ?? null);
      const eq0 = eqOf();
      await db.fill('-4.5');
      await db.press('Enter');
      await flush(page);
      await until(() => eqOf() !== eq0, 4000, 'the EQ on the Mac');
      assert.match(eqOf(), /-4\.5/);
      // back to friendly: the open category the subset hides gives way to Sound
      await page.click(tid('rf-edit-more'));
      await until(() => visible(page, tid('v6e-cat-eq')).then((v) => !v), 2000, 'friendly again');
      assert.equal(await page.getAttribute(tid('v6e-cat-sound'), 'aria-selected'), 'true');
    });

  await T('MENU900 (Ryan): the phone\'s chooser shows the Mac\'s favorites first, read-only (no star buttons)',
    async () => {
      const ids = instruments.filter((it) => !it.hidden).map((it) => `${it.ref.type}:${it.ref.id}`);
      const favs = [ids[ids.length - 1], ids[3]];
      mac.store.set('settings.favoriteInstruments', favs);
      await flush(page);
      await page.click(tid('v6e-change'));
      try {
        await until(() => page.evaluate(() => !!document.querySelector('.v6e-ch-cat[data-kind="favs"]')), 4000,
          'the Favorites kind');
        const seen = await page.evaluate(() => ({
          first: document.querySelector('.v6e-ch-cats .v6e-ch-cat')?.dataset.kind,
          n: document.querySelector('.v6e-ch-cat[data-kind="favs"] small')?.textContent,
          buttons: document.querySelectorAll('button.v6e-ch-star').length,
        }));
        assert.deepEqual(seen, { first: 'favs', n: '2', buttons: 0 }, 'on top, two, no star buttons');
        await page.click('.v6e-ch-cat[data-kind="favs"]');
        const tiles = await page.evaluate(() => [...document.querySelectorAll('.v6e-ch-cell')]
          .map((c) => [c.querySelector('.v6e-ch-tile').dataset.value, !!c.querySelector('span.v6e-ch-star')]));
        assert.deepEqual(tiles, favs.map((v) => [v, true]), 'the Mac\'s order, marked');
      } finally { // the chooser closed and the favorites gone, pass or fail (the next tests use the Edit panel)
        await page.keyboard.press('Escape');
        if (await page.locator('.v6e-ch-tile').count()) await page.keyboard.press('Escape');
        mac.store.set('settings.favoriteInstruments', null);
        await flush(page);
      }
    });

  await T('the friendly and Mac-only lists still match the real panels (a renamed selector fails here)', async () => {
    const found = new Set();
    const probe = async (list) => {
      for (const sel of list) if (await page.locator(sel).count()) found.add(sel);
    };
    await page.click(tid('rf-edit-more')); // the whole panel, so every category button exists
    for (const t of [`slot-${firstSlot()}`, 'drone', 'effects', 'master']) {
      await page.click(tid(`v6e-tab-${t}`));
      await sleep(200);
      await probe(FRIENDLY_HIDDEN);
    }
    // DESIGN-E UI-8: Wheels & pedal lives in Edit › Song now (no rig tab: select it as the header does)
    await page.evaluate(() => window.__remote.views.edit.editState.select('song'));
    await sleep(200);
    await probe(FRIENDLY_HIDDEN);
    await page.click(tid(`v6e-tab-slot-${firstSlot()}`));
    for (const c of ['range', 'eq']) {
      await page.click(tid(`v6e-cat-${c}`));
      await sleep(200);
      await probe(MAC_ONLY_HIDDEN);
    }
    await page.click(tid('v6e-tab-drone'));
    await page.click(tid('v6e-drone-cat-pads'));
    await sleep(200);
    await probe(MAC_ONLY_HIDDEN);
    await page.click(tid('rf-edit-more'));
    await select(page, 'drone');
    await probe(MAC_ONLY_HIDDEN);
    // DRONECHOOSE: the Drone sound chooser opens on the phone too (over its Perform); My Pads' folder button in it is
    // the Mac's (hidden), the rest of it works as the instrument chooser does here
    await page.click(tid('v6-drone-sound'));
    await until(() => page.evaluate(() => !!document.querySelector('[data-testid="v6-dchoose"] .v6e-chooser')), 4000,
      'the Drone sound chooser');
    await page.click('[data-testid="v6-dchoose"] .v6e-ch-cat[data-kind="src"]');
    await probe(MAC_ONLY_HIDDEN);
    assert.equal(await page.locator('[data-testid="v6-dc-folder"]').evaluateAll((els) => els
      .filter((e) => e.getClientRects().length).length), 0, 'the pad folder button hidden on the phone');
    assert.equal(await page.locator('[data-testid="v6-dchoose"] .v6e-ch-tile[data-value="drone:files"]').count(), 1);
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => !document.querySelector('[data-testid="v6-dchoose"]')), 4000, 'closed');
    await select(page, 'chart');
    await probe(PHONE_HIDDEN);
    await select(page, 'play');
    await page.evaluate(() => window.__remote.views.perform.openQuick());
    await sleep(200);
    await probe(MAC_ONLY_HIDDEN);
    await page.evaluate(() => window.__remote.views.perform.closeQuick());
    // PANELS (2.2): plugin-panels.js never runs on the remote, so no plugin tab reaches it; one put on the remote's
    // sidebar by hand (the module plugin-panels.js would add, its panel's root) stands in, so the three selectors are
    // checked against the real sidebar and shown hidden
    const PLUGIN_MOD = 'plugin:com.example.hello';
    await page.evaluate((id) => {
      const sb = window.__remote.views.perform.sidebar;
      sb.addModule({ id, label: 'Hello', blurb: 'Hello: a plugin’s panel', icon: '<path d="M4 4h16v16H4z"/>',
        badge: () => null, mount: (el) => {
          const d = Object.assign(document.createElement('div'), { textContent: 'Hello' });
          d.dataset.testid = 'v6-plp-panel';
          el.append(d);
          return { destroy: () => d.remove() };
        } });
      sb.open(id, true);
    }, PLUGIN_MOD);
    await sleep(200);
    await probe(MAC_ONLY_HIDDEN);
    const missing = [...FRIENDLY_HIDDEN, ...MAC_ONLY_HIDDEN, ...PHONE_HIDDEN].filter((s) => !found.has(s));
    assert.deepEqual(missing, []);
    // and each is hidden where it is listed
    for (const sel of MAC_ONLY_HIDDEN) {
      const shown = await page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length).length);
      assert.equal(shown, 0, `${sel} hidden`);
    }
    // named here too, so a list that lost them fails: the plugin's tab, rail icon and panel are all out of sight
    const pluginShown = await page.evaluate((id) => [`[data-testid="v6-sb-tab-${id}"]`, `[data-testid="v6-rb-${id}"]`,
      '[data-testid="v6-plp-panel"]'].map((q) => [q, document.querySelectorAll(q).length,
      [...document.querySelectorAll(q)].filter((e) => e.getClientRects().length).length]), PLUGIN_MOD);
    assert.deepEqual(pluginShown.map(([q, n, shown]) => [q, n > 0, shown]), pluginShown.map(([q]) => [q, true, 0]));
    await page.evaluate((id) => window.__remote.views.perform.sidebar.removeModule(id), PLUGIN_MOD);
    await select(page, 'play');
  });

  await T('phone Chart: a chart file picked on the phone is imported through the chart’s own path (store.setChart)',
    async () => {
      await page.click(tid('rf-tab-chart'));
      await until(() => visible(page, tid('v6-chart-add')), 3000, 'Add a chart…');
      await page.click(tid('v6-chart-add'));
      await page.locator(tid('v6-ce-file')).setInputFiles({ name: 'amazing-grace.cho', mimeType: 'text/plain',
        buffer: Buffer.from('{title: Amazing Grace}\n{key: G}\n[G]Amazing [C]grace how [G]sweet the sound\n') });
      await until(() => page.inputValue(tid('v6-ce-text')).then((t) => /Amazing/.test(t)), 3000, 'read on the device');
      await sleep(400); // the preview's debounce
      await page.click(tid('v6-ce-save'));
      const id = curId();
      // D56: the song on the Mac's screen: the phone asks first, and nothing is written before Update
      await until(() => page.locator(tid('rf-live')).isVisible(), 4000, 'asked first');
      assert.ok(!(mac.store.getSong(id).chart && /Amazing/.test(mac.store.getSong(id).chart.text)), 'not written yet');
      await updateLive(page);
      await until(() => mac.store.getSong(id).chart && /Amazing \[C\]grace/.test(mac.store.getSong(id).chart.text),
        4000, 'the chart on the Mac');
      assert.equal(mac.store.getSong(id).chart.name, 'amazing-grace.cho');
      await until(() => page.locator('.rf .chv-sheet, .rf [data-testid^="v6-chart-side"]').first().isVisible(), 3000,
        'the chart shows');
    });

  await T('SONGMAKE: a song a plugin makes on the Mac reaches the phone with its mark, and goes with Undo', async () => {
    const { createPluginSongs } = await import('../../../app/js/plugin-songs.js');
    let undo = null;
    const ps = createPluginSongs({ store: mac.store, toast: (t, k, o) => { undo = o?.action?.run; }, instruments: () => [
      { ref: { type: 'synth', id: 'warm-pad' }, name: 'Warm Pad', group: 'Synth Pads', params: [] }] });
    const r = await ps.call({ plugin: 'org.example.moods', name: 'Moods' }, { op: 'make', args: { name: 'Harbour',
      song: { places: [{ instrument: [{ kind: 'pad' }], level: 0.4 }] } } });
    const there = () => page.evaluate((id) => {
      const s = window.__remote.store.getSong(id);
      return s ? [s.name, s.plugin, s.pluginMade.name, s.patch.slots[0].gain] : null;
    }, r.ret.id);
    await until(() => there().then((s) => !!s), 3000, 'on the phone');
    assert.deepEqual(await there(), ['Harbour', 'org.example.moods', 'Moods', 0.4]);
    undo();
    await until(() => there().then((s) => s === null), 3000, 'gone from the phone');
  });

  await T('phone Notes: typed on the phone, saved on the Mac (song-bound, 300 ms coalescing)', async () => {
    await page.click(tid('rf-tab-more'));
    await page.click(tid('rf-more-notes'));
    const id = curId();
    const box = page.locator(tid('rf-notes-text'));
    await box.fill('Verse 1 soft\nBuild on the bridge');
    await until(() => mac.store.getSong(id).notes === 'Verse 1 soft\nBuild on the bridge', 3000, 'the notes');
    await until(() => text('rf-notes-state').then((t) => /Saved/.test(t)), 3000, 'saved');
    // the Mac writes them: the box follows (while not typing)
    await box.blur();
    mac.store.set(`songs.${id}.notes`, 'From the Mac');
    await until(() => page.inputValue(tid('rf-notes-text')).then((v) => v === 'From the Mac'), 3000, 'follows');
  });

  await T('views review B1: background / foreground and a reconnect (the Mac locked meanwhile) keep Edit open, the '
    + 'socket when it answers, and the chart import with its typed text', async () => {
    // the two reconnects let go of a live socket: WebKit then logs "WebSocket connection to … failed: The operation
    // couldn’t be completed. Socket is not connected" for the old one (CI remote-webkit); Chromium logs nothing
    watched[0].allow = IS_WEBKIT ? /^WebSocket connection to .* failed: .*Socket is not connected/ : null;
    try {
      await page.click(tid('rf-tab-edit'));
      const sock0 = await page.evaluate(() => window.__remote.transport.device);
      await page.evaluate(() => {
        window.__rfW = 0;
        window.__remote.transport.addEventListener('welcome', () => (window.__rfW += 1));
      });
      const welcomes = () => page.evaluate(() => window.__rfW);
      await backAndForth(page);
      await sleep(T_CHECK + 300);
      assert.equal(await welcomes(), 0, 'a live socket answered the ping: no reconnect');
      assert.equal(await page.getAttribute(tid('rf'), 'data-module'), 'edit');
      // a real reconnect, with the Mac locked while the page is away
      await page.evaluate(() => window.__remote.transport.reconnect());
      mac.store.set('settings.performLock', true);
      await until(() => page.evaluate(() => window.__remote.transport.state === 'live'), 6000, 'back');
      assert.ok(await welcomes() >= 1);
      assert.equal(await page.getAttribute(tid('rf'), 'data-module'), 'edit', 'Edit stays');
      assert.equal(await visible(page, tid('v6-edit')), true);
      assert.equal(await page.evaluate(() => window.__remote.transport.device), sock0);
      // the chart import, typed, through the same
      await page.click(tid('rf-tab-chart'));
      await page.evaluate(() => window.__remote.views.chart.openEdit()); // Add / Edit chart…
      await until(() => visible(page, tid('v6-ce-text')), 3000, 'the chart editor (Mac locked: trusted works)');
      await page.fill(tid('v6-ce-text'), '{title: Typed on the phone}\n[G]Still here');
      await backAndForth(page);
      await page.evaluate(() => window.__remote.transport.reconnect());
      await until(() => page.evaluate(() => window.__remote.transport.state === 'live'), 6000, 'back');
      await sleep(400);
      assert.equal(await visible(page, tid('v6-ce-text')), true, 'the dialog survived');
      assert.match(await page.inputValue(tid('v6-ce-text')), /Still here/);
      await page.click(tid('v6-ce-cancel'));
      mac.store.set('settings.performLock', false);
      await until(async () => !(await visible(page, tid('rf-lock'))), 3000, 'unlocked');
    } finally {
      watched[0].allow = null;
    }
  });

  await T('views review S4: the banner moves the remote’s panels down; the Notes heading with the song stays visible',
    async () => {
      await page.click(tid('rf-tab-more'));
      await page.click(tid('rf-more-notes'));
      await page.evaluate(() => window.__remote.controller.onCtl({ ...window.__remote.controller.ctl,
        status: { ...window.__remote.controller.ctl.status, audio: 'stalled' } }));
      await until(() => visible(page, tid('rf-banner')), 2000, 'the banner');
      const b = await page.locator(tid('rf-banner')).boundingBox();
      const h = await page.locator(tid('rf-notes-song')).boundingBox();
      assert.ok(h.y >= b.y + b.height - 1, `the heading (${h.y}) under the banner (${b.y + b.height})`);
      const top = await page.evaluate(() => { // what is drawn at the heading's middle is the heading
        const r = document.querySelector('[data-testid="rf-notes-song"]').getBoundingClientRect();
        return document.elementFromPoint(r.x + 10, r.y + r.height / 2)?.dataset.testid;
      });
      assert.equal(top, 'rf-notes-song');
      await page.evaluate(() => window.__remote.controller.onCtl({ ...window.__remote.controller.ctl,
        status: { ...window.__remote.controller.ctl.status, audio: 'running' } }));
    });

  await T('views review S7 (Ryan 2026-11-29): a CSV song list picked on the remote is not imported: the review says '
    + 'to add song lists at the Mac; nothing reaches the Mac', async () => {
    const before = Object.keys(mac.store.get().songs).length;
    await page.click(tid('rf-tab-chart'));
    await page.evaluate(() => window.__remote.views.chart.openEdit()); // Add / Edit chart…
    await until(() => visible(page, tid('v6-ce-text')), 3000, 'the editor');
    const rows = Array.from({ length: 8 }, (_, i) => `Placeholder ${i + 1},Writer ${i + 1}`);
    await page.locator(tid('v6-ce-file')).setInputFiles({ name: 'set-list.csv', mimeType: 'text/csv',
      buffer: Buffer.from(['Title,Author', ...rows].join('\n')) });
    await until(() => page.inputValue(tid('v6-ce-text')).then((t) => /Placeholder 8/.test(t)), 3000, 'read');
    await until(() => visible(page, tid('chart-csv-mac')), 3000, 'the review says so');
    assert.match(await text('chart-csv-mac'), /add song lists at the Mac/);
    assert.equal(await page.isDisabled(tid('v6-ce-save')), true, 'nothing to save');
    await page.click(tid('v6-ce-cancel'));
    await sleep(300);
    assert.equal(Object.keys(mac.store.get().songs).length, before);
    assert.equal(await page.evaluate(() => window.__remote.store.queued()), 0);
  });

  await T('views review S3: leaving the Song bank closes it; 30 visits leak no listeners or nodes', async () => {
    await page.click(tid('rf-tab-more'));
    await page.click(tid('rf-more-bank'));
    await until(() => page.evaluate(() => window.__remote.views.perform.bank?.isOpen), 2000, 'open');
    await page.click(tid('rf-tab-play'));
    assert.equal(await page.evaluate(() => window.__remote.views.perform.bank.isOpen), false, 'closed on leaving');
    assert.equal(await visible(page, tid('v6-strips')), true, 'Play shows the strips');
    if (!IS_CHROMIUM) {
      skip('views review S3 (its 30-visit node / listener count)', 'CDP Memory.getDOMCounters and '
        + 'HeapProfiler.collectGarbage: Chromium only (the Song bank closing on leaving ran above)');
      return;
    }
    const cdp = await page.context().newCDPSession(page);
    // D52 page (the S3 flake, 2 of 7 on the core branch: nodes 2978 → 3027): Memory.getDOMCounters counts a node
    // until Blink finalizes it, and under load that sweep lags the forced GC, so a reading could still hold ~48
    // unreachable nodes (absent from DOM.getDetachedDomNodes, gone at the next reading). Read until two readings in a
    // row agree: a real leak is reachable and reads the same every time, so the bounds below stay as they were.
    const counters = async () => {
      let c = null;
      for (let k = 0, prev = -1; k < 10; k++) {
        await cdp.send('HeapProfiler.collectGarbage');
        await sleep(60);
        c = await cdp.send('Memory.getDOMCounters');
        if (k >= 2 && c.nodes === prev) break;
        prev = c.nodes;
      }
      return [c.nodes, c.jsEventListeners];
    };
    const visit = () => page.evaluate(() => {
      window.__remote.layout.select('bank');
      window.__remote.layout.select('play');
    });
    for (let i = 0; i < 3; i++) await visit(); // warm
    const a = await counters();
    for (let i = 0; i < 30; i++) await visit();
    const z = await counters();
    assert.ok(z[1] - a[1] <= 4, `listeners ${a[1]} → ${z[1]}`);
    assert.ok(z[0] - a[0] <= 40, `nodes ${a[0]} → ${z[0]}`);
    await cdp.detach();
  });

  // ======================================================================== laptop, a control phone, both at once
  const laptop = await newPage({ width: 1440, height: 900 }, false);
  const ctlPage = await newPage({ width: 390, height: 844 }, true);
  let laptopDevice = null;

  await T('laptop: rail + the v6 layout (strips and sidebar side by side); shortcuts ⌘← ⌘→ 1–9 ⌘E ⌘.', async () => {
    laptopDevice = await pairPage(laptop, mac, origin, { trusted: true });
    await viewsUp(laptop);
    assert.equal(await laptop.getAttribute(tid('rf'), 'data-layout'), 'laptop');
    assert.equal(await visible(laptop, tid('rf-rail')), true);
    assert.equal(await visible(laptop, tid('rf-tabs')), false);
    await laptop.click(tid('rf-rail-play'));
    for (const id of ['v6-songbar', 'v6-strips', 'v6-right', 'v6-left']) {
      assert.equal(await visible(laptop, tid(id)), true, `${id} on the laptop's stage`);
    }
    await blurAll(laptop); // the keys on the page, not on a control
    const before = curId();
    await laptop.keyboard.press(`${MOD}+ArrowRight`); // views review B2: ⌘→ (Ctrl→ off Apple), as the Mac
    await until(() => curId() !== before, 5000, '⌘→ = Next on the Mac');
    await laptop.keyboard.press('2');
    await until(() => laptop.getAttribute(tid('rf'), 'data-module').then((m) => m === 'setlist'), 2000, '2 = Setlist');
    assert.equal(await laptop.evaluate(() => window.__remote.views.perform.sidebar.tab), 'setlist');
    // ⌘ on a Mac host (layout.js APPLE reads the platform), Ctrl elsewhere: a fixed Control+e only worked off Apple
    // (CI remote-webkit on macos-15: "timed out waiting for ⌘E = Edit")
    await laptop.keyboard.press(`${MOD}+e`);
    await until(() => visible(laptop, tid('v6-edit')), 3000, '⌘E = Edit');
    await laptop.keyboard.press(`${MOD}+e`);
    await until(() => visible(laptop, tid('v6-perform')), 3000, '⌘E = Perform');
    const n = mac.actions.filter((a) => a === 'panic').length;
    await laptop.keyboard.press(`${MOD}+.`);
    await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, '⌘. = PANIC on the Mac');
  });

  // PANELS (2.2): on the laptop the v6 sidebar's tabs and rail show, so a plugin's tab would too without
  // MAC_ONLY_HIDDEN: one put on the sidebar by hand (as plugin-panels.js would on the Mac) shows nothing here
  await T('laptop: a plugin’s sidebar tab, rail button and panel stay hidden (PANELS, MAC_ONLY_HIDDEN)', async () => {
    const id = 'plugin:com.example.hello';
    await laptop.click(tid('rf-rail-play'));
    await laptop.evaluate((m) => {
      const sb = window.__remote.views.perform.sidebar;
      sb.addModule({ id: m, label: 'Hello', blurb: 'Hello: a plugin’s panel', icon: '<path d="M4 4h16v16H4z"/>',
        badge: () => null, mount: (el) => {
          const d = Object.assign(document.createElement('div'), { textContent: 'Hello' });
          d.dataset.testid = 'v6-plp-panel';
          el.append(d);
          return { destroy: () => d.remove() };
        } });
      sb.open(m, true);
    }, id);
    try {
      await sleep(200);
      const seen = await laptop.evaluate((m) => [`[data-testid="v6-sb-tab-${m}"]`, `[data-testid="v6-rb-${m}"]`,
        '[data-testid="v6-plp-panel"]'].map((q) => [q, document.querySelectorAll(q).length > 0,
        [...document.querySelectorAll(q)].filter((e) => e.getClientRects().length).length]), id);
      assert.deepEqual(seen, seen.map(([q]) => [q, true, 0]), 'there, and out of sight');
      // Rig's own tabs still show beside it
      assert.equal(await visible(laptop, tid('v6-sb-tab-setlist')), true);
    } finally {
      await laptop.evaluate((m) => window.__remote.views.perform.sidebar.removeModule(m), id);
    }
  });

  await T('laptop Settings: Chord charts off takes the chart away and on brings it back (this device’s); a panel’s ✕ '
    + 'goes back to the stage', async () => {
    await laptop.click(tid('rf-rail-settings'));
    await until(() => visible(laptop, tid('rf-panel-settings')), 2000, 'Settings');
    const mods = () => laptop.evaluate(() => window.__remote.views.perform.sidebar.modules);
    assert.ok((await mods()).includes('chart'));
    await laptop.click(tid('rf-set-charts'));
    await until(async () => !(await mods()).includes('chart'), 3000, 'the chart module gone');
    assert.equal(mac.store.get().settings.chartView, undefined, 'never sent: the Mac keeps its own');
    await laptop.click(tid('rf-set-charts'));
    await until(async () => (await mods()).includes('chart'), 3000, 'back');
    await laptop.click(tid('rf-panel-close')); // ⌘E twice above left the stage on Play
    await until(() => laptop.getAttribute(tid('rf'), 'data-module').then((m) => m === 'play'), 2000, 'the stage');
  });

  await T('ATTACK (D72): Fade in and the Room’s cuts from the remote’s Edit reach the Mac’s song, with no browser note; '
    + 'under the Mac’s Lock they do what Size does', async () => {
    const slide = (id, pos) => laptop.evaluate(([t, p]) => {
      const inp = document.querySelector(`[data-testid="${t}"] input`);
      inp.value = String(p);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }, [id, pos]);
    const patch = () => mac.store.getSong(curId()).patch;
    const k = patch().slots.findIndex((s) => s && s.instrument.type === 'sampler');
    assert.ok(k >= 0, 'a sampled place');
    await laptop.click(tid('rf-rail-edit'));
    await laptop.click(tid(`v6e-tab-slot-${k}`));
    await laptop.click(tid('v6e-cat-adv'));
    await until(() => visible(laptop, tid('v6e-fadein')), 3000, 'Fade in');
    await slide('v6e-fadein', 500);
    await until(() => patch().slots[k].attack === 2, 3000, 'on the Mac');
    await until(() => text('v6e-fadein-say', laptop).then((t) => /takes 2\.0 s/.test(t)), 3000, 'no browser note');
    await laptop.click(tid('v6e-tab-effects'));
    await laptop.click(tid('v6e-effects-cat-space'));
    await until(() => visible(laptop, tid('v6e-fx-lowcut')), 3000, 'Low cut');
    await slide('v6e-fx-lowcut', 700);
    await until(() => patch().fx.reverb.lowCut > 200, 3000, 'the cut on the Mac');
    assert.doesNotMatch(await text('v6e-fx-cutsay', laptop), /browser/);
    const at = { ...patch().fx.reverb };
    mac.store.set('settings.performLock', true);
    try {
      await sleep(500); // the phone hears of the lock
      await slide('v6e-fx-lowcut', 100);
      await laptop.evaluate(() => { // the neighbour (Size), the same way
        const inp = document.querySelector('[data-bind="fx.reverb.size"] input');
        if (inp) {
          inp.value = '20';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      await sleep(400);
      assert.equal(patch().fx.reverb.lowCut !== at.lowCut, patch().fx.reverb.size !== at.size,
        'a full-access remote works through the lock, the cut like the size');
    } finally {
      mac.store.set('settings.performLock', false);
      await sleep(500);
    }
    mac.store.set(`slots.${k}.attack`, 0);
    mac.store.set('fx.reverb.lowCut', 20);
    await until(() => text('v6e-fx-lowcut', laptop).then((t) => /Off/.test(t)), 3000, 'the Mac’s own change comes back');
    await blurAll(laptop);
  });

  await T('views review B2: no song change from a focused slider or button (plain or ⌘ arrows); 1–9 / [ ] / ⌘E '
    + 'neither; ⌘→ on Perform does', async () => {
    await laptop.click(tid('rf-rail-edit'));
    await laptop.click(tid(`v6e-tab-slot-${firstSlot()}`));
    await laptop.click(tid('v6e-cat-sound'));
    const slider = laptop.locator('.v6e-pane input[type="range"]').first();
    await slider.focus();
    const v0 = await slider.inputValue();
    const song0 = curId();
    for (const k of ['ArrowRight', `${MOD}+ArrowRight`, 'ArrowLeft', '2', ']', `${MOD}+e`]) {
      await laptop.keyboard.press(k);
      await sleep(150);
    }
    assert.equal(curId(), song0, 'the Mac’s song never moved');
    assert.equal(await laptop.getAttribute(tid('rf'), 'data-module'), 'edit', 'still Edit');
    assert.notEqual(await slider.inputValue(), v0, 'the slider took its arrows');
    // a focused button on Perform: the same
    await laptop.click(tid('rf-rail-play'));
    await laptop.locator(tid('v6-songmenu-btn')).focus();
    await laptop.keyboard.press(`${MOD}+ArrowRight`);
    await sleep(300);
    assert.equal(curId(), song0);
    await blurAll(laptop);
    await laptop.keyboard.press(`${MOD}+ArrowRight`);
    await until(() => curId() !== song0, 5000, '⌘→ on Perform, nothing focused');
  });

  await T('views review S1: Esc on Perform panics (hidden alertdialogs no longer count); Esc in a shown dialog closes '
    + 'it and does not panic', async () => {
    await laptop.click(tid('rf-rail-play'));
    await blurAll(laptop);
    let n = panics();
    await laptop.keyboard.press('Escape');
    await until(() => panics() > n, 3000, 'Esc = PANIC on Perform');
    await laptop.click(tid('rf-rail-chart'));
    const s = curId();
    await laptop.evaluate(() => window.__remote.views.chart.openEdit());
    await until(() => visible(laptop, tid('v6-ce-text')), 3000, 'the chart editor');
    n = panics();
    await laptop.keyboard.press('Escape');
    await until(async () => !(await visible(laptop, tid('v6-ce-text'))), 3000, 'Esc closed the dialog');
    await sleep(300);
    assert.equal(panics(), n, 'and did not panic');
    assert.equal(curId(), s);
  });

  await T('Edited from: an edit from the laptop shows “Edited from …” on the phone, not on the laptop', async () => {
    const id = curId();
    await laptop.click(tid('rf-rail-notes'));
    await laptop.locator(tid('rf-notes-text')).fill('Laptop wrote this');
    await until(() => mac.store.getSong(id).notes === 'Laptop wrote this', 3000, 'on the Mac');
    await until(() => text('rf-edited-top').then((t) => /^Edited from /.test(t || '')), 3000, 'the phone says so');
    assert.equal(await visible(page, tid('rf-edited-top')), true);
    assert.equal(await visible(laptop, tid('rf-edited-top')), false, 'not its own edits');
  });

  await T('Revert from the remote: the changed count agrees with the Mac’s snapshot; holding Revert restores it',
    async () => {
      await laptop.click(tid('rf-rail-play'));
      const id = curId();
      const base = mac.baseline;
      assert.equal(base && base.id, id, 'the Mac has a Revert snapshot for this song');
      const i = firstSlot();
      const g0 = base.song.patch.slots[i].gain;
      await laptop.evaluate(([path, g]) => window.__remote.store.set(path, g), [`songs.${id}.patch.slots.${i}.gain`,
        Math.max(0, g0 - 0.25)]);
      await until(() => mac.store.getSong(id).patch.slots[i].gain !== g0, 3000, 'the gain on the Mac');
      // a level move reads "levels only" (perform.js changeCount): counted against the Mac's snapshot
      await until(() => text('v6-revert', laptop).then((t) => !/nothing changed/.test(t)), 3000, 'counted here');
      const box = await laptop.locator(tid('v6-revert')).boundingBox();
      await laptop.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await laptop.mouse.down();
      await sleep(900); // HOLD_MS 600
      await laptop.mouse.up();
      await until(() => mac.store.getSong(id).patch.slots[i].gain === g0, 4000, 'reverted on the Mac');
      await until(() => text('v6-revert', laptop).then((t) => /nothing changed/.test(t)), 3000, 'and on the remote');
    });

  await T('banners (§3.1): the Mac’s stalled sound and its not-saving library show under the header; Restart audio '
    + '(trusted) reaches the Mac', async () => {
    const said = (on) => page.evaluate((on) => window.__remote.controller.onCtl({
      ...window.__remote.controller.ctl, status: { ...window.__remote.controller.ctl.status, audio: on ? 'stalled'
        : 'running', library: { readOnly: false } } }), on);
    await said(true); // the ctl as remote-host sends it when the Mac's audio stalls (the fake engine never does)
    await until(() => visible(page, tid('rf-banner')), 2000, 'the banner');
    assert.match(await text('rf-banner-text'), /sound has stopped/);
    const restarts = () => mac.engine.calls.filter((c) => c[0] === 'restart').length;
    const n = restarts();
    await page.click(tid('rf-banner-restart'));
    await until(() => restarts() > n, 3000, 'the Mac’s engine restarted');
    await said(false);
    await until(async () => !(await visible(page, tid('rf-banner'))), 2000, 'gone');
  });

  await T('Lock overlay: the Mac locked shows “Mac locked”; a trusted device’s views stay live and its edits land',
    async () => {
      await page.click(tid('rf-lock-btn')); // the header's Lock: the Mac's real Lock
      await until(() => mac.store.get().settings.performLock === true, 3000, 'the Mac locked');
      await until(() => visible(page, tid('rf-lock')), 3000, 'Mac locked on the phone');
      await page.click(tid('rf-tab-play'));
      assert.equal(await page.evaluate(() => document.querySelector('.v6-perform').classList.contains('locked')),
        false, 'trusted: the views see no Lock (D49)');
      const id = curId();
      const i = firstSlot();
      const g0 = mac.store.getSong(id).patch.slots[i].gain;
      await page.evaluate(([path, g]) => window.__remote.store.set(path, g), [`songs.${id}.patch.slots.${i}.gain`,
        Math.max(0, g0 - 0.1)]);
      await until(() => mac.store.getSong(id).patch.slots[i].gain !== g0, 3000, 'an edit under Lock');
      await page.click(tid('rf-lock-btn'));
      await until(() => mac.store.get().settings.performLock === false, 3000, 'unlocked from the phone');
    });

  await T('Control device: view-only (the views’ Lock look, Edit and Song bank need full access, notes read-only); '
    + 'its Next and the Drone tile (D34) still work', async () => {
    await pairPage(ctlPage, mac, origin, { trusted: false });
    await viewsUp(ctlPage);
    assert.equal(await text('rf-tier', ctlPage), 'Control');
    await until(() => ctlPage.evaluate(() => document.querySelector('.v6-perform').classList.contains('locked')),
      3000, 'the views show Lock');
    // views review S2: the trusted-only controls the Lock look left enabled are gone; the strips are not touchable
    for (const sel of [...CONTROL_HIDDEN, ...CONTROL_ONLY_HIDDEN]) {
      const shown = await ctlPage.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length)
        .length);
      assert.equal(shown, 0, `${sel} hidden on Control`);
    }
    for (const id of ['v6-snap-save', 'v6-space', 'v6-key', 'v6-revert']) {
      assert.ok(await ctlPage.locator(tid(id)).count(), `${id} exists (the list still matches the views)`);
    }
    const fader = ctlPage.locator(`${tid(`v6-strip-${firstSlot()}`)} input[type="range"]`).first();
    assert.equal(await fader.evaluate((e) => getComputedStyle(e).pointerEvents), 'none');
    // and a control that moved itself anyway (the keys) shows the store's value again after the refusal
    const v0 = await fader.inputValue();
    await fader.focus();
    await ctlPage.keyboard.press('ArrowDown');
    await ctlPage.keyboard.press('ArrowDown');
    await until(() => fader.inputValue().then((v) => v === v0), 3000, `the fader back at ${v0}`);
    await blurAll(ctlPage);
    await ctlPage.click(tid('rf-tab-edit'));
    await until(() => text('rf-toast', ctlPage).then((t) => /Full access is needed to edit/.test(t)), 2000,
      'Edit refused');
    assert.notEqual(await ctlPage.getAttribute(tid('rf'), 'data-module'), 'edit');
    await ctlPage.click(tid('rf-tab-more'));
    await ctlPage.click(tid('rf-more-notes'));
    assert.equal(await ctlPage.getAttribute(tid('rf-notes-text'), 'readonly'), '');
    const id = curId();
    const ok = await ctlPage.evaluate((id) => window.__remote.store.set(`songs.${id}.patch.slots.0.gain`, 0.1), id);
    assert.equal(ok, false, 'a write is refused on the page');
    await ctlPage.click(tid('rf-tab-play'));
    const before = curId();
    await ctlPage.click(tid('rf-play-next'));
    await until(() => curId() !== before, 5000, 'D34 Next from Control');
    // D34's drone on / off from the v6 Drone module's ON tile (droneOff / droneOn commands, not a song write)
    await ctlPage.click(tid('rf-tab-more'));
    await ctlPage.click(tid('rf-more-drone'));
    const droneOn = () => mac.store.currentSong().drone.mode !== 'off';
    const on0 = droneOn();
    await ctlPage.click(tid('v6-drone-on'));
    await until(() => droneOn() !== on0, 3000, 'the drone toggled on the Mac');
    await until(() => ctlPage.getAttribute(tid('v6-drone-on'), 'aria-pressed').then((p) => p === String(!on0)), 3000,
      'the tile follows the Mac');
    await ctlPage.click(tid('v6-drone-on'));
    await until(() => droneOn() === on0, 3000, 'and back');
  });

  await T('switch-on review B1: the Control badge opens Device; a "Full access is needed" hint asks for it and shows '
    + 'the check number', async () => {
    await select(ctlPage, 'play');
    await ctlPage.click(tid('rf-tier')); // a real tap on the badge (the suite used to call layout.select)
    await until(() => ctlPage.getAttribute(tid('rf'), 'data-module').then((m) => m === 'device'), 2000, 'Device');
    assert.equal(await visible(ctlPage, tid('rf-trust')), true, 'the access buttons are there');
    await select(ctlPage, 'play');
    await ctlPage.click(tid('rf-tab-edit'));
    await until(() => visible(ctlPage, tid('rf-ask-full')), 2000, 'the hint has its button');
    assert.match(await text('rf-toast', ctlPage), /Full access is needed to edit/);
    const dev = await ctlPage.evaluate(() => window.__remote.transport.device);
    await ctlPage.click(tid('rf-ask-full'));
    const check = await until(async () => {
      const r = (await mac.info()).requests.find((x) => x.device === dev);
      return r && r.check;
    }, 4000, 'asked at the Mac');
    assert.equal((await mac.info()).requests.find((x) => x.device === dev).scope, 'full');
    await until(() => ctlPage.getAttribute(tid('rf'), 'data-module').then((m) => m === 'device'), 2000, 'Device');
    await until(() => text('rf-check', ctlPage).then((t) => new RegExp(`Check number ${check} \\(asking for `
      + 'Full access\\)').test(t || '')), 3000, 'the check number and the scope');
    // the same hint while it waits: "See the request" opens Device and asks nothing more
    await select(ctlPage, 'play');
    await ctlPage.click(tid('rf-tab-edit'));
    await until(() => text('rf-ask-full', ctlPage).then((t) => t === 'See the request'), 2000, 'waiting');
    // drop the request: the later cases want a plain Control phone
    await ctlPage.evaluate(() => window.__remote.transport.send({ t: 'trust', want: false }));
    await until(async () => !(await mac.info()).requests.some((x) => x.device === dev), 3000, 'dropped');
    await select(ctlPage, 'play');
  });

  await T('switch-on review N8: the Mac’s screen lock: Control says “Mac screen locked · PANIC only” and only PANIC '
    + 'works; full access still goes to the next song', async () => {
    mac.send('screenlock 1');
    try {
      await until(async () => await visible(ctlPage, tid('rf-lock'))
        && /^Mac screen locked · PANIC only$/.test(await text('rf-lock', ctlPage)), 3000, 'said on Control');
      await until(async () => await visible(page, tid('rf-lock'))
        && /^Mac screen locked$/.test(await text('rf-lock', page)), 3000, 'and on full access');
      assert.equal(await ctlPage.isDisabled(tid('rf-play-next')), true, 'Control: Next off');
      const before = curId();
      await page.waitForTimeout(750); // D91: a Next within 0.7 s of the last case's is a double press
      await page.click(tid('rf-play-next'));
      await until(() => curId() !== before, 4000, 'full access: Next under the screen lock');
      const n = panics();
      await ctlPage.click(tid('rf-panic'));
      await until(() => panics() > n, 3000, 'PANIC from Control');
    } finally {
      mac.send('screenlock 0');
    }
    await until(async () => !(await visible(ctlPage, tid('rf-lock'))), 3000, 'unlocked');
  });

  await T('spy pass: no view read a controller or engine member the remote lacks, but the feature-detected ones',
    async () => {
      const ok = new Set([...ENGINE_DETECTED.map((k) => `engine.${k}`),
        ...CONTROLLER_DETECTED.map((k) => `controller.${k}`)]);
      for (const p of [page, laptop]) {
        await paceNav();
        await p.goto(`${origin}/full/?spy=1`);
        await viewsUp(p);
        for (const m of ['play', 'setlist', 'chart', 'drone', 'click', 'edit']) {
          await select(p, m);
          await sleep(150);
        }
        for (const t of [`slot-${firstSlot()}`, 'drone', 'effects', 'master']) {
          if (await visible(p, tid(`v6e-tab-${t}`))) await p.click(tid(`v6e-tab-${t}`));
          await sleep(100);
        }
        if (await visible(p, tid('rf-edit-more'))) await p.click(tid('rf-edit-more'));
        await p.click(tid(`v6e-tab-slot-${firstSlot()}`));
        for (const c of ['sound', 'eq', 'range', 'touch', 'sustain', 'sends', 'notes', 'adv']) {
          await p.click(tid(`v6e-cat-${c}`));
          await sleep(100);
        }
        await select(p, 'play');
        await p.evaluate(() => window.__remote.views.perform.openQuick());
        await sleep(150);
        await p.evaluate(() => window.__remote.views.perform.closeQuick());
        const seen = await p.evaluate(() => [...window.__remote.spy]);
        const bad = seen.filter((k) => !ok.has(k));
        assert.deepEqual(bad, [], `${p === page ? 'phone' : 'laptop'} read: ${seen.join(', ')}`);
      }
    });

  // ======================================================================== §9 step 9: meters and the spectrum
  // The fake Mac's engine plays a tone: remote-host reads its analysers and slot level (as on the Mac) and the real
  // server forwards `m` to the devices that subscribed, the spectrum to full access only (N8).
  const meterStats = (p) => p.evaluate(() => ({ ...window.__remote.meters.stats(), sub: window.__remote.meters.sub }));
  const toneOn = (slot) => {
    const bin = Math.round(1000 / (48000 / 2 / 1024));
    const an = (amp) => ({
      fftSize: 2048, frequencyBinCount: 1024,
      getFloatTimeDomainData(b) {
        b.fill(0);
        b[0] = amp;
      },
      getFloatFrequencyData(a) {
        a.fill(-120);
        a[bin] = -12;
      },
    });
    mac.engine.analyserL = an(0.5);
    mac.engine.analyserR = an(0.4);
    mac.engine.slotLevel = (i) => (i === slot ? { peak: 0.6, rms: 0.3 } : { peak: 0, rms: 0 });
  };
  const toneOff = () => {
    mac.engine.analyserL = mac.engine.analyserR = null;
    mac.engine.slotLevel = () => ({ peak: 0, rms: 0 });
  };
  const scale = (p, sel, axis) => p.locator(sel).first().evaluate((e, ax) => {
    const m = /scale([XY])\(([-\d.]+)\)/.exec(e.style.transform || '');
    return m && m[1] === ax ? Number(m[2]) : null;
  }, axis);

  await T('step 9: a strip meter and the output meter move with the Mac’s sound, on Control too; the full-access '
    + 'phone’s EQ gets the spectrum, Control never gets `f`, and a hidden page or a meter off screen unsubscribes',
  async () => {
    const i = firstSlot();
    toneOn(i);
    try {
      for (const p of [page, ctlPage]) {
        await select(p, 'play');
        // the strip's bar (levelMeter: its cover shrinks as the level rises) and the header's output meter
        await until(async () => (await scale(p, `${tid(`v6-strip-${i}`)} .lvl-cover`, 'Y') ?? 1) < 0.5, 4000,
          `${p === page ? 'full access' : 'Control'}: the strip meter moves`);
        await until(async () => (await scale(p, `${tid('rf-out-meter')} .meter-fill`, 'X') ?? 0) > 0.5, 4000,
          'the output meter moves');
        const st = await meterStats(p);
        assert.ok(st.sub.slots.includes(i) && st.sub.out, `subscribed: ${JSON.stringify(st.sub)}`);
        assert.equal(st.sub.rta, false, 'no spectrum on Play');
      }
      // the full-access phone's EQ: the spectrum behind the curve
      await page.evaluate(() => window.__remote.layout.select('edit'));
      await page.click(tid(`v6e-tab-slot-${i}`));
      if (!(await visible(page, tid('v6e-cat-eq'))) && await visible(page, tid('rf-edit-more'))) {
        await page.click(tid('rf-edit-more')); // the phone's friendly subset: More… for the whole panel
      }
      await page.click(tid('v6e-cat-eq'));
      await until(() => meterStats(page).then((s) => s.sub.rta && s.spectrumFrames > 3), 5000, 'spectrum frames');
      assert.equal(mac.host.subs.rta, true, 'the Mac reads the RTA');
      // Control asks for the spectrum itself (a raw sub): the server strips `f` for it (N8)
      const ctl0 = await meterStats(ctlPage);
      await ctlPage.evaluate(() => window.__remote.transport.send({ t: 'sub', meters: { slots: [0], out: true,
        rta: true } }));
      await sleep(1500);
      const ctl1 = await meterStats(ctlPage);
      assert.ok(ctl1.frames > ctl0.frames + 5, 'Control still gets levels');
      assert.equal(ctl1.spectrumFrames, 0, 'Control never gets f');
      assert.ok((await meterStats(page)).spectrumFrames > 10, 'while full access does');
      // the EQ closes (Play): nobody reads the spectrum, dropped within 2 s
      await select(page, 'play');
      await until(() => meterStats(page).then((s) => !s.sub.rta), 4000, 'rta dropped');
      // a module without meters on Control: its levels go after 2 s
      await select(ctlPage, 'setlist');
      await until(() => meterStats(ctlPage).then((s) => !s.sub.out && !s.sub.slots.length), 5000,
        'Control: nothing on screen, nothing subscribed');
      // a hidden page drops everything at once, and asks again when it is back
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await until(() => meterStats(page).then((s) => !s.sub.out && !s.sub.slots.length), 1000, 'hidden: none');
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await until(() => meterStats(page).then((s) => s.sub.slots.includes(i)), 3000, 'visible: asked again');
      // silence: the bars fall back
      toneOff();
      await until(async () => (await scale(page, `${tid(`v6-strip-${i}`)} .lvl-cover`, 'Y') ?? 1) > 0.95, 5000,
        'silence: the strip meter falls back');
    } finally {
      toneOff();
    }
  });

  // every page here comes from 127.0.0.1, one address for the server's 6-per-address cap (a phone and a laptop on a
  // real network are two): the laptop and the Control phone leave before the next pages load
  await laptop.context().close();
  await ctlPage.context().close();

  // ======================================================================== D52: Charts & notes, phone approval
  const chartsPage = await newPage({ width: 390, height: 844 }, true);
  let chartsDevice = null;
  const tierOf = (p) => p.evaluate(() => window.__remote.transport.tier);

  await T('D52: a Control phone asks to edit charts & notes: the check number and the scope show; `allow <device> '
    + '<check> charts` makes it Charts & notes', async () => {
    chartsDevice = await pairPage(chartsPage, mac, origin, { trusted: false });
    await viewsUp(chartsPage);
    await select(chartsPage, 'device');
    assert.equal(await text('rf-trust-charts', chartsPage), 'Edit charts & notes');
    assert.equal(await text('rf-trust', chartsPage), 'Full access');
    await chartsPage.click(tid('rf-trust-charts'));
    const shown = await until(async () => {
      const m = /Check number (\d+) \(asking for Charts & notes\)/.exec(await text('rf-check', chartsPage) || '');
      return m && Number(m[1]);
    }, 4000, 'the check number with the scope');
    const info = await mac.info();
    const req = info.requests.find((r) => r.device === chartsDevice);
    assert.equal(req.scope, 'charts');
    assert.equal(req.check, shown);
    await mac.allow(chartsDevice, shown, 'charts');
    await until(() => tierOf(chartsPage).then((t) => t === 'charts'), 4000, 'charts');
    assert.equal(await text('rf-tier', chartsPage), 'Charts & notes');
    assert.equal(await text('rf-trust', chartsPage), 'Ask for full access');
    assert.equal(await text('rf-trust-charts', chartsPage), 'Drop to Control');
  });

  await T('D52: a Charts & notes phone can’t change a fader or open Edit; it writes notes; under the Mac’s Lock it '
    + 'keeps charts, notes and PANIC (D55, Ryan 2026-11-29), and says so', async () => {
    await select(chartsPage, 'play');
    const i = firstSlot();
    const fader = chartsPage.locator(`${tid(`v6-strip-${i}`)} input[type="range"]`).first();
    assert.equal(await fader.evaluate((e) => getComputedStyle(e).pointerEvents), 'none', 'not touchable');
    const id = curId();
    const g0 = mac.store.getSong(id).patch.slots[i].gain;
    const ok = await chartsPage.evaluate(([p, g]) => window.__remote.store.set(p, g),
      [`songs.${id}.patch.slots.${i}.gain`, Math.max(0, g0 - 0.2)]);
    assert.equal(ok, false, 'refused on the page');
    for (const sel of CONTROL_HIDDEN) {
      const shown = await chartsPage.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length)
        .length);
      assert.equal(shown, 0, `${sel} hidden on Charts & notes`);
    }
    await chartsPage.click(tid('rf-tab-edit'));
    await until(() => text('rf-toast', chartsPage).then((t) => /Full access is needed to edit/.test(t)), 2000,
      'Edit refused');
    await chartsPage.click(tid('rf-tab-more'));
    await chartsPage.click(tid('rf-more-notes'));
    await chartsPage.locator(tid('rf-notes-text')).fill('Guest: capo 3');
    await until(() => mac.store.getSong(id).notes === 'Guest: capo 3', 3000, 'the notes on the Mac (never held)');
    await sleep(300);
    assert.equal(mac.store.getSong(id).patch.slots[i].gain, g0, 'the fader never moved on the Mac');
    mac.store.set('settings.performLock', true);
    // shown, not only its text (the badge's text is kept up to date while it is hidden)
    await until(async () => await visible(chartsPage, tid('rf-lock'))
      && /Mac locked · charts, notes and PANIC/.test(await text('rf-lock', chartsPage)), 3000, 'said');
    try {
      // D55 (Ryan 2026-11-29): the notes box stays writable under Lock (the Mac's gate decides what it takes)
      assert.equal(await chartsPage.getAttribute(tid('rf-notes-text'), 'readonly'), null, 'notes stay writable');
      const g1 = await chartsPage.evaluate(([p, g]) => window.__remote.store.set(p, g),
        [`songs.${id}.patch.slots.${i}.gain`, 0.1]);
      assert.equal(g1, false, 'the rest stays refused');
      const n = panics();
      await chartsPage.click(tid('rf-panic'));
      await until(() => panics() > n, 3000, 'PANIC still works');
    } finally {
      mac.store.set('settings.performLock', false);
    }
    await until(async () => !(await visible(chartsPage, tid('rf-lock'))), 3000, 'unlocked');
  });

  await T('switch-on review S4, D55: on Charts & notes the chart’s own “Add a chart…” / “Edit chart…” opens the '
    + 'editor, under the Mac’s Lock too (Ryan 2026-11-29)', async () => {
    await select(chartsPage, 'chart');
    await until(() => visible(chartsPage, tid('v6-chart-edit')), 3000, 'the button');
    await chartsPage.click(tid('v6-chart-edit'));
    await until(() => visible(chartsPage, tid('v6-ce-text')), 3000, 'the editor opens');
    await chartsPage.click(tid('v6-ce-cancel'));
    mac.store.set('settings.performLock', true);
    try {
      await until(() => visible(chartsPage, tid('rf-lock')), 3000, 'locked');
      assert.equal(await chartsPage.isDisabled(tid('v6-chart-edit')), false, 'on under the Lock');
      await chartsPage.click(tid('v6-chart-edit'));
      await until(() => visible(chartsPage, tid('v6-ce-text')), 3000, 'the editor opens under the Lock');
      await chartsPage.click(tid('v6-ce-cancel'));
    } finally {
      mac.store.set('settings.performLock', false);
    }
    await until(async () => !(await chartsPage.isDisabled(tid('v6-chart-edit'))), 3000, 'on again');
  });

  await T('D56 (Ryan 2026-11-30): a chart edit of the song on the Mac’s screen asks “Update it live?”: Cancel sends '
    + 'nothing and keeps the editor’s text; Update writes it on the Mac at once; a write without `live` is refused '
    + 'need-confirm', async () => {
    const id = curId();
    const before = JSON.stringify(mac.store.getSong(id).chart ?? null);
    await select(chartsPage, 'chart');
    await chartsPage.evaluate(() => window.__remote.views.chart.openEdit());
    await until(() => visible(chartsPage, tid('v6-ce-text')), 3000, 'the editor (Charts & notes may)');
    assert.equal(await chartsPage.locator(tid('chart-offers')).count(), 0, 'no offers to change the song');
    await chartsPage.fill(tid('v6-ce-text'), '{title: Guest fix}\n[G]Fixed by the guest');
    await sleep(400);
    await chartsPage.click(tid('v6-ce-save'));
    await updateLive(chartsPage, 'cancel');
    await sleep(300);
    assert.equal(JSON.stringify(mac.store.getSong(id).chart ?? null), before, 'Cancel: nothing written');
    assert.equal(await visible(chartsPage, tid('v6-ce-text')), true, 'the editor stays open');
    assert.match(await chartsPage.inputValue(tid('v6-ce-text')), /Fixed by the guest/, 'with the text');
    assert.equal(await chartsPage.isDisabled(tid('v6-ce-save')), false, 'Save works again');
    assert.equal((await chartsPage.textContent(tid('chart-error')).catch(() => '')) || '', '', 'nothing to say');
    // re-review R2-S4: Esc is Cancel too: the question goes, the editor and its text stay, nothing is written
    await chartsPage.click(tid('v6-ce-save'));
    await until(() => chartsPage.locator(tid('rf-live')).isVisible(), 4000, 'asked again');
    await chartsPage.keyboard.press('Escape');
    await until(async () => !(await chartsPage.locator(tid('rf-live')).isVisible()), 2000, 'Esc: the question goes');
    await sleep(300);
    assert.equal(await visible(chartsPage, tid('v6-ce-text')), true, 'Esc: the editor stays open');
    assert.match(await chartsPage.inputValue(tid('v6-ce-text')), /Fixed by the guest/, 'Esc: with the text');
    assert.equal(JSON.stringify(mac.store.getSong(id).chart ?? null), before, 'Esc: nothing written');
    await chartsPage.click(tid('v6-ce-save'));
    await updateLive(chartsPage);
    await until(() => /Fixed by the guest/.test((mac.store.getSong(id).chart || {}).text || ''), 4000,
      'on the Mac at once (no hold, no chooser)');
    await until(async () => !(await visible(chartsPage, tid('v6-ce-text'))), 3000, 'saved: the editor closes');
    assert.equal(mac.store.getSong(id).chartHistory.list.at(-1).dev, chartsDevice, 'the guest’s version');
    // the race: a write that says nothing of the question (the song came on screen after the page checked)
    const ack = await chartsPage.evaluate((i) => window.__remote.transport.request({ t: 'op', op: 'setChart',
      args: [i, { text: '[C]Unasked', format: 'chordpro' }] }), id);
    assert.equal(ack.ok, false);
    assert.equal(ack.error, 'need-confirm');
    assert.deepEqual(ack.ret, { needConfirm: true, songId: id });
    assert.match(mac.store.getSong(id).chart.text, /Fixed by the guest/, 'nothing written');
    // notes are never asked about
    await chartsPage.evaluate((i) => window.__remote.store.set(`songs.${i}.notes`, 'Never asked'), id);
    await chartsPage.evaluate(() => window.__remote.store.flushOut());
    await until(() => mac.store.getSong(id).notes === 'Never asked', 3000, 'the notes at once');
    assert.equal(await chartsPage.locator(tid('rf-live')).isVisible(), false);
  });

  await T('D52: a full-access phone approves a second phone: the request card with three picks, “Charts & notes '
    + 'only”, the right number', async () => {
    const second = await newPage({ width: 390, height: 844 }, true);
    const dev2 = await pairPage(second, mac, origin, { trusted: false });
    await viewsUp(second);
    await select(second, 'device');
    await second.click(tid('rf-trust')); // Full access
    const check = await until(async () => {
      const r = (await mac.info()).requests.find((x) => x.device === dev2);
      return r && r.check;
    }, 4000, 'the request');
    await until(() => visible(page, tid(`rf-req-${dev2}`)), 4000, 'the card on the full-access phone');
    const picks = await page.locator(`${tid(`rf-req-${dev2}`)} .rf-pick`).allTextContents();
    // switch-on review S1: the card's text never says "null"
    assert.doesNotMatch(await text('rf-approvals'), /null/);
    assert.equal(picks.length, 3);
    assert.ok(picks.includes(String(check)), 'the check is one of the picks');
    // lane D52-ui3: ticked by default on a phone (least privilege); the Mac's card is not
    assert.equal(await page.isChecked(tid(`rf-approve-only-${dev2}`)), true, 'Charts & notes only by default');
    await until(() => page.isEnabled(tid(`rf-pick-${dev2}-${check}`)), 2000, 'after the 1 s rule');
    await page.click(tid(`rf-pick-${dev2}-${check}`));
    await until(() => tierOf(second).then((t) => t === 'charts'), 4000, 'charts, not more than the card allowed');
    // switch-on review S6: who and what was given
    await until(() => text('rf-approve-msg').then((t) => /^Allowed .+: Charts & notes\.$/.test(t || '')), 2000,
      'said on the approver');
    assert.doesNotMatch(await text('rf-approvals'), /null/);
    const row = (await mac.info()).devices.find((d) => d.id === dev2);
    assert.ok(row && row.approvedBy, `the Mac records who allowed it (${JSON.stringify(row)})`);
    // d4f66dc (REVIEW-7 S7-2): "Phones can approve" off ends what phones allowed, and the page says why
    mac.send('phonesapprove 0');
    try {
      await until(() => tierOf(second).then((t) => t === 'control'), 4000, 'control again');
      await until(() => text('rf-toast', second).then((t) => /The Mac ended access given by phones/.test(t || '')),
        3000, 'said on the phone');
    } finally {
      mac.send('phonesapprove 1');
    }
    // full access from a phone: the person unticks "Charts & notes only" first
    const askFull = async () => {
      await second.click(tid('rf-trust'));
      return until(async () => {
        const r = (await mac.info()).requests.find((x) => x.device === dev2);
        return r && r.check;
      }, 6000, 'the request');
    };
    await sleep(5200); // the device's trust bucket (2, then 1 per 5 s)
    let c2 = await askFull();
    await until(() => visible(page, tid(`rf-approve-only-${dev2}`)), 4000, 'the card again');
    await page.uncheck(tid(`rf-approve-only-${dev2}`));
    await until(() => page.isEnabled(tid(`rf-pick-${dev2}-${c2}`)), 2000, 'after the 1 s rule');
    await page.click(tid(`rf-pick-${dev2}-${c2}`));
    await until(() => tierOf(second).then((t) => t === 'trusted'), 4000, 'full access, unticked');
    // core2 (macLimited on the list entry): the Mac makes it Charts & notes; asked again, the phone's card shows
    // the cap up front and offers only the charts grant
    mac.send(`charts ${dev2}`);
    await until(() => tierOf(second).then((t) => t === 'charts'), 4000, 'charts at the Mac');
    await sleep(5200);
    c2 = await askFull();
    await until(() => visible(page, tid(`rf-approve-capped-${dev2}`)), 4000, 'the cap on the card');
    assert.match(await text(`rf-approve-capped-${dev2}`), /The Mac allowed this device Charts & notes only/);
    assert.equal(await page.locator(tid(`rf-approve-only-${dev2}`)).count(), 0, 'no full-access choice');
    const sent = [];
    await page.exposeFunction('__d52Sent', (m) => sent.push(m)).catch(() => {});
    await page.evaluate(() => {
      const t = window.__remote.transport;
      if (t.__d52Wrapped) return;
      const orig = t.request.bind(t);
      t.request = (m) => {
        window.__d52Sent(m);
        return orig(m);
      };
      t.__d52Wrapped = true;
    });
    await until(() => page.isEnabled(tid(`rf-pick-${dev2}-${c2}`)), 2000, 'after the 1 s rule');
    await page.click(tid(`rf-pick-${dev2}-${c2}`));
    await until(() => sent.some((m) => m.t === 'allow'), 3000, 'the answer sent');
    assert.equal(sent.find((m) => m.t === 'allow').scope, 'charts', 'only the charts grant');
    await until(() => text('rf-approve-msg').then((t) => /Allowed/.test(t || '')), 3000, 'allowed (charts)');
    assert.equal(await tierOf(second), 'charts');
    await second.context().close();
  });

  const editChart = async (p, body) => {
    await select(p, 'chart');
    await p.evaluate(() => window.__remote.views.chart.openEdit());
    await until(() => visible(p, tid('v6-ce-text')), 3000, 'the editor');
    await p.fill(tid('v6-ce-text'), body);
    await sleep(400); // the preview's debounce
    await p.click(tid('v6-ce-save'));
  };

  // ======================================================================== D55: chart history (Ryan 2026-11-29)
  const histTexts = (id) => (mac.store.getSong(id).chartHistory?.list || [])
    .map((e) => (e.chart ? e.chart.text : null));
  /**
   * A phone's versions' author, as the store records it (withAuthor → authorName): its name at the Mac, but a name
   * like the Mac's (WebKit on the macOS runner: "Mac", from the User-Agent) gets " (remote)" (D55 review S4).
   */
  const authorOf = async (p) => {
    const dev = await p.evaluate(() => window.__remote.transport.device);
    return authorName((await mac.info()).devices.find((d) => d.id === dev).name);
  };
  await T('D55: a helper’s chart edit is a version with their name; the Mac undoes it, then redoes it', async () => {
    const id = curId();
    const name = await authorOf(chartsPage);
    await editChart(chartsPage, '{title: Helper fix}\n[G]Fixed by the helper');
    await updateLive(chartsPage); // D56: the song on screen
    await until(() => /Fixed by the helper/.test(mac.store.getSong(id).chart?.text || ''), 3000, 'on the Mac');
    const h = mac.store.getSong(id).chartHistory;
    assert.equal(h.list.at(-1).by, name, 'the version is the helper’s');
    const before = h.list.at(-2).chart?.text ?? null;
    assert.equal(mac.store.chartHistory(id, 'undo').ok, true, 'the Mac undoes it');
    assert.equal(mac.store.getSong(id).chart?.text ?? null, before);
    // the helper's phone follows (a patch), and its History shows the versions
    await until(() => chartsPage.evaluate((i) => window.__remote.store.getSong(i).chart?.text ?? null, id)
      .then((t) => t === before), 3000, 'the phone follows');
    assert.equal(mac.store.chartHistory(id, 'redo').ok, true, 'and redoes it');
    assert.match(mac.store.getSong(id).chart.text, /Fixed by the helper/);
    await until(() => visible(chartsPage, tid('v6-chart-history')), 3000, 'History on the helper’s phone');
  });

  await T('D55: a full-access phone restores an old version under the Mac’s Lock (History › a version › Restore): a '
    + 'new version, its name; the song on screen asks first (D56), as any chart write', async () => {
    const id = curId();
    await select(page, 'chart');
    await until(() => visible(page, tid('v6-chart-history')), 3000, 'History');
    const n0 = histTexts(id).length;
    const want = histTexts(id)[0];
    mac.store.set('settings.performLock', true);
    try {
      await page.click(tid('v6-chart-history'));
      await until(() => visible(page, tid('chart-history')), 3000, 'the dialog');
      await page.click(tid('chart-hist-v-0'));
      assert.equal(await text('chart-hist-preview'), want ?? '(no chart in this version)', 'the preview');
      await page.click(tid('chart-hist-restore'));
      await updateLive(page);
      await until(() => histTexts(id).length === n0 + 1, 3000, 'a new version');
      assert.equal(mac.store.getSong(id).chart?.text ?? null, want, 'the old version, back');
      const phone = await authorOf(page);
      assert.equal(mac.store.getSong(id).chartHistory.list.at(-1).by, phone, 'the phone’s version, not this Mac’s');
      assert.doesNotMatch(phone, /^(?:this |the |my )?mac$/i, 'never named as the Mac (S4)');
      await page.click(tid('chart-hist-close'));
    } finally {
      mac.store.set('settings.performLock', false);
    }
  });

  // D55 review S9: the Mac's gate takes these under Lock since 591d79c, so a `locked` here is a failure, not a SKIP
  await T('D55 (Ryan 2026-11-29): a Charts & notes phone under the Mac’s Lock: its chart editor, Save and History stay '
    + 'on; the song on screen asks, then is written at once (D56); another song’s chart, the notes and a history step '
    + 'are written at once',
  async () => {
    const id = curId();
    const other = mac.store.get().songOrder.find((x) => x !== id);
    mac.store.setChart(other, { text: '[C]The Mac’s chart of another song', format: 'chordpro' });
    mac.store.set('settings.performLock', true);
    try {
      await until(async () => await visible(chartsPage, tid('rf-lock'))
        && /charts, notes and PANIC/.test(await text('rf-lock', chartsPage)), 3000, 'the header says what works');
      await select(chartsPage, 'chart');
      assert.equal(await chartsPage.isDisabled(tid('v6-chart-edit')), false, 'Edit chart stays on');
      await editChart(chartsPage, '{title: Under Lock}\n[G]Saved under Lock');
      await updateLive(chartsPage); // never `locked`
      await until(() => /Saved under Lock/.test(mac.store.getSong(id).chart?.text || ''), 3000, 'on the Mac');
      // a song that is not playing: written at once, under Lock
      const r = await chartsPage.evaluate(async (o) => {
        const x = window.__remote.store.setChart(o, { text: '[C]Other song under Lock', format: 'chordpro' });
        return x && x.wait ? x.wait : x;
      }, other);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(await chartsPage.locator(tid('rf-live')).isVisible(), false, 'not on screen: not asked');
      await until(() => /Other song under Lock/.test(mac.store.getSong(other).chart?.text || ''), 3000,
        'the other song’s chart on the Mac');
      // the notes: at once (never held, Ryan 2026-11-30)
      await chartsPage.evaluate((i) => window.__remote.store.set(`songs.${i}.notes`, 'Lock notes'), id);
      await chartsPage.evaluate(() => window.__remote.store.flushOut());
      await until(() => mac.store.getSong(id).notes === 'Lock notes', 3000, 'the notes on the Mac');
      // a history step (Undo, from the version shown) of the song that is not playing: at once
      const before = histTexts(other).at(-2);
      assert.match(before, /The Mac’s chart of another song/);
      await until(() => chartsPage.evaluate((o) => window.__remote.store.getSong(o).chartHistory?.list?.length ?? 0,
        other).then((n) => n >= 1), 3000, 'the phone has the Mac’s versions');
      const shownId = await chartsPage.evaluate((o) => {
        const h = window.__remote.store.getSong(o).chartHistory;
        return h.list[h.pos].id;
      }, other);
      assert.equal(shownId, mac.store.getSong(other).chartHistory.list.at(-1).id, 'review S1: the same ids');
      await chartsPage.evaluate(([o, v]) => window.__remote.store.chartHistory(o, 'undo', v), [other, shownId]);
      await until(() => (mac.store.getSong(other).chart?.text ?? null) === (before ?? null), 3000, 'undone at once');
    } finally {
      mac.store.set('settings.performLock', false);
    }
  });

  await T('D56: nothing waits on the Mac for a device: Remove of the Charts & notes phone leaves the chart as it is',
    async () => {
      const id = curId();
      const before = JSON.stringify(mac.store.getSong(id).chart);
      mac.send(`remove ${chartsDevice}`);
      await until(async () => !(await mac.info()).devices.some((d) => d.id === chartsDevice), 4000, 'removed');
      await sleep(300);
      assert.equal(JSON.stringify(mac.store.getSong(id).chart), before, 'nothing written for it later');
    });

  await T('D52: “Pairing code” on the full-access phone: a new code and its link; the Mac’s code is that one',
    async () => {
      await select(page, 'device');
      await page.click(tid('rf-newcode'));
      const code = await until(() => text('rf-newcode-code').catch(() => null)
        .then((t) => (/^\d{6}$/.test(t || '') ? t : null)), 3000, 'the code');
      assert.match(await text('rf-newcode-url'), new RegExp(`#p=${code}$`));
      assert.equal((await mac.info()).code, code);
      await select(chartsPage, 'device');
      assert.equal(await visible(chartsPage, tid('rf-newcode-row')), false, 'not below full access');
      await chartsPage.context().close();
    });

  // §9 step 10: touch targets at phone sizes, the layout WebKit (Safari) has to get right as Chromium does
  await T('switch-on review S6: the pairing card’s optional name reaches the Mac (requests read it), and is offered '
    + 'again next time', async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const p = await c.newPage();
    const watch = watchPage(p, 'pair-name');
    await paceNav();
    await p.goto(`${origin}/full/`);
    await until(() => visible(p, tid('rf-pair')), 8000, 'the pairing card');
    assert.equal(await p.inputValue(tid('rf-pair-name')), '', 'nothing yet');
    await p.fill(tid('rf-pair-name'), "Sam's iPhone");
    await p.fill(tid('rf-code'), (await mac.info()).code);
    await p.click(tid('rf-pair-btn'));
    await until(() => p.evaluate(() => window.__remote.transport.state === 'live'), 8000, 'paired');
    const dev = await p.evaluate(() => window.__remote.transport.device);
    const row = (await mac.info()).devices.find((d) => d.id === dev);
    assert.equal(row && row.name, "Sam's iPhone");
    await p.evaluate(() => window.__remote.transport.send({ t: 'trust', want: true, scope: 'charts' }));
    await until(async () => (await mac.info()).requests.some((r) => r.device === dev && r.name === "Sam's iPhone"),
      3000, 'the request reads the name');
    await p.evaluate(() => window.__remote.transport.send({ t: 'trust', want: false }));
    // next time (a new tab of the same browser, unpaired): the name is offered again
    const p2 = await c.newPage();
    await paceNav();
    await p2.goto(`${origin}/full/`);
    await until(() => p2.inputValue(tid('rf-pair-name')).then((v) => v === "Sam's iPhone"), 8000, 'offered again');
    assert.deepEqual([...watch.errors, ...watch.bad], []);
    await c.close();
  });

  await T('step 10: phone touch targets (320 × 568, 375 × 667, 390 × 844): PANIC, the play bar and the tabs are ≥ 44 × '
    + '44 CSS px, on screen, nothing over them, no sideways scroll', async () => {
    for (const [w, hgt] of [[320, 568], [375, 667], [390, 844]]) {
      const c = await browser.newContext({ viewport: { width: w, height: hgt }, hasTouch: true, isMobile: true });
      const p = await c.newPage();
      const watch = watchPage(p, `targets-${w}`);
      await pairPage(p, mac, origin, { trusted: true });
      await viewsUp(p);
      await select(p, 'play');
      await sleep(300);
      const r = await p.evaluate(() => {
        const sel = '[data-testid="rf-panic"], [data-testid="rf-play-prev"], [data-testid="rf-play-next"], .rf-tab';
        return {
          items: [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => {
            const b = e.getBoundingClientRect();
            const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
            return { id: e.dataset.testid, w: b.width, h: b.height, top: b.top, bottom: b.bottom, left: b.left,
              right: b.right, hit: !!hit && (hit === e || e.contains(hit)) };
          }),
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const where = `${w} × ${hgt}`;
      assert.ok(r.items.length >= 8, `${where}: PANIC, the play bar and 5 tabs (${r.items.length})`);
      for (const it of r.items) {
        assert.ok(it.w >= 44 && it.h >= 44, `${where}: ${it.id} ${it.w.toFixed(1)} × ${it.h.toFixed(1)}`);
        assert.ok(it.top >= 0 && it.bottom <= hgt + 0.5 && it.left >= 0 && it.right <= w + 0.5,
          `${where}: ${it.id} on screen`);
        assert.ok(it.hit, `${where}: nothing covers ${it.id}`);
      }
      assert.ok(r.sideways <= 0, `${where}: no sideways scroll (${r.sideways} px)`);
      assert.deepEqual([...watch.errors, ...watch.bad], []);
      await c.close();
    }
  });

  await T('views review S6: a phone in landscape (844 × 390, 932 × 430) is a phone: tabs down the left, PANIC and the '
    + 'strips on screen', async () => {
    for (const [w, hgt] of [[844, 390], [932, 430]]) {
      const c = await browser.newContext({ viewport: { width: w, height: hgt }, hasTouch: true, isMobile: true });
      const p = await c.newPage();
      watched.push(watchPage(p, `land${w}`));
      await pairPage(p, mac, origin, { trusted: false });
      await viewsUp(p);
      assert.equal(await p.getAttribute(tid('rf'), 'data-layout'), 'phone');
      assert.equal(await p.getAttribute(tid('rf'), 'data-orient'), 'landscape');
      for (const m of ['play', 'setlist', 'chart']) {
        await p.click(tid(`rf-tab-${m}`));
        await sleep(250);
        await p.screenshot({ path: `${SHOTS}/land${w}-${m}.png` });
      }
      await p.click(tid('rf-tab-play'));
      const inView = async (sel) => {
        const b = await p.locator(sel).first().boundingBox();
        return b && b.x >= 0 && b.y >= 0 && b.x + b.width <= w + 1 && b.y + b.height <= hgt + 1;
      };
      for (const id of ['rf-panic', 'rf-tab-play', 'rf-tab-more', 'rf-play-next']) assert.ok(await inView(tid(id)), id);
      const tabs = await p.locator(tid('rf-tabs')).boundingBox();
      assert.ok(tabs.height > tabs.width, 'the tab bar is a column');
      const strips = await p.locator(tid('v6-strips')).boundingBox();
      assert.ok(strips.height <= hgt, `the strips fit (${Math.round(strips.height)} px)`);
      await c.close();
    }
  });

  // ======================================================================== the core's last cases
  await T('dropped to Control under the Mac’s Lock: Next is refused, PANIC gets through', async () => {
    await select(page, 'device');
    await page.click(tid('rf-trust')); // Drop full access
    await until(() => text('rf-tier').then((t) => t === 'Control'), 4000, 'Control');
    mac.store.set('settings.performLock', true);
    await until(() => page.isVisible(tid('rf-lock')), 4000, 'Mac locked');
    assert.equal(await page.isDisabled(tid('rf-next')), true, 'only PANIC under Lock');
    const before = curId();
    const ran = await page.evaluate(() => window.__remote.controller.nextSong());
    assert.equal(ran, false);
    await until(() => text('rf-toast').then((t) => /locked/.test(t)), 2000, 'locked toast');
    assert.equal(curId(), before);
    const n = mac.actions.filter((a) => a === 'panic').length;
    await page.click(tid('rf-panic'));
    await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, 'PANIC on the Mac');
    mac.store.set('settings.performLock', false);
    await until(async () => !(await page.isVisible(tid('rf-lock'))), 3000, 'unlocked');
  });

  await T('round 5 B5-2: after a reload (the same device, a new socket and new ids) PANIC runs on the Mac',
    async () => {
      const n = mac.actions.filter((a) => a === 'panic').length;
      await page.click(tid('rf-next')); // an id from the first load…
      await paceNav();
      await page.reload();
      await until(() => text('rf-tier').then((t) => t === 'Control'), 6000, 'back');
      await page.click(tid('rf-panic')); // …and the reloaded page's first ids
      await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, 'PANIC on the Mac');
    });

  await T('/basic/ is the D34 page; `/` with the full page on is the detector', async () => {
    // WebKit's open pages fill the address's socket cap: the server closes idle kept-alive sockets to make room
    // (static-server test), and undici can reuse one it just closed ("TypeError: fetch failed", CI remote-webkit).
    // A GET is tried once more there, as a browser does
    const get = (u) => fetch(u).catch((err) => (IS_WEBKIT ? sleep(200).then(() => fetch(u)) : Promise.reject(err)));
    const basic = await (await get(`${origin}/basic/`)).text();
    assert.equal(basic, fs.readFileSync(BASIC, 'utf8'));
    const det = await (await get(`${origin}/`)).text();
    assert.equal(det, fs.readFileSync(path.join(APP, 'remote/detect.html'), 'utf8'));
    const full = await get(`${origin}/full/`);
    assert.match(full.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.match(await full.text(), /\/v\/e2e1\/remote\/full\/boot\.js/);
  });

  await T('Remove at the Mac: the page says so and never pairs again by itself, not even from the QR link reloaded',
    async () => {
      mac.send('remove d1');
      await until(() => page.isVisible(tid('rf-pair')), 4000, 'the pairing card');
      assert.match(await text('rf-pair-note'), /removed at the Mac/);
      const { code } = await mac.info();
      const posts = pairPosts.length;
      await paceNav();
      await page.goto(`${origin}/#p=${code}`); // the same QR link again, the pairing window still open
      await page.waitForURL(/\/full\//);
      await until(() => page.isVisible(tid('rf-pair')), 4000, 'the pairing card');
      await sleep(500);
      assert.equal(pairPosts.length, posts, 'no POST /api/pair');
      assert.equal(await page.inputValue(tid('rf-code')), code, 'offered: the code is filled in');
      await page.click(tid('rf-pair-btn'));
      await until(() => text('rf-tier').then((t) => t === 'Control'), 6000, 'paired again');
    });

  await T('round 6 S6-1: a module that fails to load (the first time) makes the page reload once, then it works',
    async () => {
      const c2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p2 = await c2.newPage();
      // a socket the Mac closed mid page load: the warm-up's fetch (steps 6–7, boot.js) and the module load itself
      const way = await startDropper(mac.port, { file: '/remote/full/remote-store.js' });
      const loads = [];
      p2.on('load', () => loads.push(p2.url()));
      const { code } = await mac.info();
      await paceNav();
      await p2.goto(`http://127.0.0.1:${way.port}/full/#p=${code}`);
      // a short wait per look, so `until` keeps its 8 s (textContent's own 30 s wait hid what the page showed)
      const tier = () => p2.textContent(tid('rf-tier'), { timeout: 250 }).catch(() => null);
      try {
        // (now and then the browser fails the reloaded page's load as well: the page tries again by itself, RETRY_MS)
        await until(() => tier().then((t) => t === 'Control'), 8000 + RETRY_MS, 'paired after the reload');
      } catch (err) {
        // (evaluate has no limit of its own, and a page that never answered has nothing to evaluate in)
        const ask = (f) => Promise.race([p2.evaluate(f).catch((e) => String(e)), sleep(2000).then(() => 'no answer')]);
        const body = await ask(() => document.body.innerText.slice(0, 300));
        const flag = await ask(() => sessionStorage.getItem('worship-rig.remote.full.reloaded'));
        throw new Error(`${err.message}: dropped ${way.dropped()}, loads ${JSON.stringify(loads)}, reload flag `
          + `${JSON.stringify(flag)}, page ${JSON.stringify(body)}`);
      }
      assert.ok(way.dropped() >= 2, `the failed load (warm-up + module): ${way.dropped()} dropped`);
      assert.ok(loads.length >= 2, `reloaded (${loads.length} loads)`);
      assert.equal(await p2.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.reloaded')), null);
      await c2.close();
      way.close();
    });

  await T('steps 6–7: a view module that fails to load (warm-up and import) reloads the page once; the views mount',
    async () => {
      const c3 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p3 = await c3.newPage();
      // the warm-up's fetch and the import's fail
      const way = await startDropper(mac.port, { file: '/js/views/v6/perform.js' });
      const loads = [];
      p3.on('load', () => loads.push(p3.url()));
      if (VERBOSE) {
        p3.on('console', (m) => console.log(`   [p3] ${m.type()}: ${m.text()}`));
        p3.on('load', () => p3.evaluate(() => JSON.stringify(sessionStorage))
          .then((x) => console.log(`   [p3] load ${x}`), () => {}));
        p3.on('requestfailed', (r) => console.log(`   [p3] failed ${r.url()} ${r.failure()?.errorText}`));
        p3.on('response', (r) => r.status() >= 400 && console.log(`   [p3] ${r.status()} ${r.url()}`));
      }
      const { code } = await mac.info();
      await paceNav();
      await p3.goto(`http://127.0.0.1:${way.port}/full/#p=${code}`);
      await until(() => loads.length >= 2, 15000, 'the one reload');
      // (the reload's base waits on the server's 1-per-5-s snapshot token, views review S8: more room than viewsUp)
      await until(() => p3.evaluate(() => !!window.__remote?.views).catch(() => false), 30000, 'the views after it');
      assert.ok(way.dropped() >= 2, `${way.dropped()} dropped`);
      assert.equal(loads.length, 2, `one reload, not a loop: ${loads.join(' | ')}`);
      assert.equal(await p3.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.views-reloaded')), null);
      await c3.close();
      way.close();
    });

  await T('zero console errors, no HTTP ≥ 400 on any page; the Mac side saw no refused publish', async () => {
    // every one, in the log: the failure's stack shows only its first lines
    for (const e of watched.flatMap((w) => [...w.errors, ...w.bad])) console.log(`      page: ${e}`);
    assert.deepEqual(watched.flatMap((w) => w.errors), []);
    assert.deepEqual(watched.flatMap((w) => w.bad), []);
    assert.deepEqual(mac.errors, []);
  });
} finally {
  await browser.close();
  await mac.stop();
}

// views review S5: the Mac app updated while the page stayed open (the server back with another build id on the same
// address). Its own Macs and browser: the old build's files answer 404 here, which is the signal (no error watch).
{
  const port = await freePort();
  let m1 = await startMac(bin, { instruments, build: 'e2e1', port });
  const b2 = await launch(pw);
  try {
    await T('views review S5: the Mac comes back with another build: the page reloads once into it; a welcome naming '
      + 'another build reloads once per build, then says so', async () => {
      const c = await b2.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const p = await c.newPage();
      const o = `http://127.0.0.1:${port}`;
      await pairPage(p, m1, o, { trusted: false });
      await viewsUp(p);
      assert.equal(await p.evaluate(() => window.__remote.build), 'e2e1');
      await m1.stop();
      m1 = await startMac(bin, { instruments, build: 'e2e2', port });
      await until(() => p.evaluate(() => window.__remote && window.__remote.build).catch(() => null)
        .then((b) => b === 'e2e2'), 20000, 'reloaded into e2e2');
      assert.equal(await p.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.build-reloaded')), 'e2e1');
      // welcome.build (the native lane adds it): another build reloads, once per build
      const welcome = (b) => p.evaluate((b) => window.__remote.transport.dispatchEvent(Object.assign(
        new Event('welcome'), { detail: { build: b } })), b);
      await welcome('e2e9').catch(() => {});
      await until(() => p.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.build-reloaded'))
        .catch(() => null).then((k) => k === 'e2e2'), 10000, 'reloaded once for it');
      // (the restarted Mac forgot the pairing: the page waits on its pairing card, which is enough here)
      await until(() => p.evaluate(() => !!window.__remote?.transport).catch(() => false), 10000, 'back');
      await sleep(300);
      await welcome('e2e9');
      await until(() => p.textContent(tid('rf-toast')).then((t) => /The Mac was updated/.test(t)), 3000,
        'said, not looped');
      await c.close();
    });
  } finally {
    await b2.close();
    await m1.stop();
  }
}

// switch-on review S3: Full remote switched off at the Mac with a phone on the page (the server back on the same
// address with the basic page only): the page says so and offers the basic page, never a bare "not found"
{
  const port = await freePort();
  let m1 = await startMac(bin, { instruments, build: 'e2e1', port });
  const b3 = await launch(pw);
  try {
    await T('switch-on review S3: Full remote turned off with a phone on the page: “Full remote was turned off at the '
      + 'Mac” and the basic page’s link, not “not found”', async () => {
      const c = await b3.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const p = await c.newPage();
      const o = `http://127.0.0.1:${port}`;
      await pairPage(p, m1, o, { trusted: false });
      await viewsUp(p);
      await m1.stop();
      m1 = await startMac(bin, { instruments, port, v2: false });
      await until(() => visible(p, tid('rf-gone')).catch(() => false), 20000, 'said');
      assert.match(new URL(p.url()).pathname, /^\/full\//, 'no reload into "not found"');
      assert.equal(await p.getAttribute(tid('rf-gone-basic'), 'href'), '/');
      assert.equal(await visible(p, tid('rf-stage')), false, 'the page’s dead controls are gone');
      await p.click(tid('rf-gone-basic'));
      await p.waitForURL(`${o}/`);
      assert.equal((await (await fetch(`${o}/`)).text()).length > 0, true);
      assert.ok(await p.locator('#panic').count(), 'the basic page (its PANIC)');
      await c.close();
    });
  } finally {
    await b3.close();
    await m1.stop();
  }
}

// WebKit (Safari's engine; the remote's floor is Safari / iOS 17.5, O3): a smoke run when Playwright has it here
const wkDir = process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(process.env.PLAYWRIGHT_BROWSERS_PATH)
  ? fs.readdirSync(process.env.PLAYWRIGHT_BROWSERS_PATH).find((d) => d.startsWith('webkit')) : null;
if (IS_WEBKIT) {
  console.log('  - WebKit smoke: not needed, the whole suite ran on WebKit');
} else if (!wkDir) {
  console.log('  - WebKit: not installed under PLAYWRIGHT_BROWSERS_PATH (skipped; the Safari 17.5 parse / API lint '
    + 'is test/unit/remote/full-page.test.mjs)');
} else {
  const mac2 = await startMac(bin, { instruments, build: 'e2e2' });
  const wk = await pw.webkit.launch({ headless: true });
  try {
    await T('WebKit phone: pair, full access, the views mount, Edit opens, zero errors', async () => {
      const ctx = await wk.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const p = await ctx.newPage();
      const w = watchPage(p, 'webkit');
      await pairPage(p, mac2, `http://127.0.0.1:${mac2.port}`, { trusted: true });
      await viewsUp(p);
      await select(p, 'edit');
      await until(() => visible(p, tid('v6e-sentence')), 4000, 'Edit');
      assert.deepEqual([...w.errors, ...w.bad], []);
    });
  } finally {
    await wk.close();
    await mac2.stop();
  }
}

dog.stop();
{ // PHONECARD (D92): a playing plugin's card on this page
  const c = spawnSync(process.execPath, [fileURLToPath(new URL('./cards.mjs', import.meta.url))], { stdio: 'inherit', timeout: 240000 });
  results.push({ name: 'cards.mjs', ok: c.status === 0 });
}
const failed = results.filter((r) => !r.ok);
if (VERBOSE && failed.length) console.log(failed.map((f) => f.name).join('\n'));
console.log(`\nremote-full: ${results.length - failed.length}/${results.length} passed${skippedNote()}`);
process.exit(failed.length ? 1 : 0);
