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
// WebKit: a project when PLAYWRIGHT_BROWSERS_PATH has it (`webkit-*`), else noted as skipped (the cloud box has none).
// Browsers: PLAYWRIGHT_BROWSERS_PATH (the cloud box: /home/claude/pw).
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {
  APP, BASIC, sleep, until, findDevHost, realInstruments, startMac, watchPage, pairPage,
} from './fake-mac.mjs';
import { FRIENDLY_HIDDEN, MAC_ONLY_HIDDEN, PHONE_HIDDEN } from '../../../app/remote/full/layout.js';
import { ENGINE_DETECTED, CONTROLLER_DETECTED } from '../../../app/remote/full/views.js';

const VERBOSE = !!process.env.VERBOSE;
const results = [];
const T = async (name, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ name, ok: false, err });
    const stack = String(err && err.stack ? err.stack : err).split('\n').slice(0, 10);
    console.log(`  ✗ ${name}\n      ${stack.join('\n      ')}`);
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
const browser = await pw.chromium.launch({ headless: true });
const origin = `http://127.0.0.1:${mac.port}`;
const watched = [];
const pairPosts = [];
async function newPage(viewport, phone) {
  const ctx = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone, acceptDownloads: true });
  const page = await ctx.newPage();
  watched.push(watchPage(page, `${viewport.width}#${watched.length}`));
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
const select = (p, m) => p.evaluate((m) => window.__remote.layout.select(m), m);
const viewsUp = (p) => until(() => p.evaluate(() => !!(window.__remote && window.__remote.views)), 20000, 'the views');
const visible = (p, sel) => p.locator(sel).first().isVisible();
const flush = (p) => p.evaluate(() => window.__remote.store.flushOut());
/** The first instrument of the Mac's current song (its Edit tab has every category). */
const firstSlot = () => mac.store.currentSong().patch.slots.findIndex((x) => x && x.instrument);

try {
  // ======================================================================== page core (steps 4–5)
  await T('`/` detects a current browser and goes to /full/ with the code; the page pairs with it, is Control and '
    + 'shows the Mac’s song from the snapshot', async () => {
    const { code } = await mac.info();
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
      mac.send(`allow d1 ${shown}`);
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
    await select(page, 'chart');
    await probe(PHONE_HIDDEN);
    await select(page, 'play');
    await page.evaluate(() => window.__remote.views.perform.openQuick());
    await sleep(200);
    await probe(MAC_ONLY_HIDDEN);
    await page.evaluate(() => window.__remote.views.perform.closeQuick());
    const missing = [...FRIENDLY_HIDDEN, ...MAC_ONLY_HIDDEN, ...PHONE_HIDDEN].filter((s) => !found.has(s));
    assert.deepEqual(missing, []);
    // and each is hidden where it is listed
    for (const sel of MAC_ONLY_HIDDEN) {
      const shown = await page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length).length);
      assert.equal(shown, 0, `${sel} hidden`);
    }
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
      await until(() => mac.store.getSong(id).chart && /Amazing \[C\]grace/.test(mac.store.getSong(id).chart.text),
        4000, 'the chart on the Mac');
      assert.equal(mac.store.getSong(id).chart.name, 'amazing-grace.cho');
      await until(() => page.locator('.rf .chv-sheet, .rf [data-testid^="v6-chart-side"]').first().isVisible(), 3000,
        'the chart shows');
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

  // ======================================================================== laptop, a control phone, both at once
  const laptop = await newPage({ width: 1440, height: 900 }, false);
  const ctlPage = await newPage({ width: 390, height: 844 }, true);
  let laptopDevice = null;

  await T('laptop: rail + the v6 layout (strips and sidebar side by side); shortcuts ← → 1–9 ⌘E ⌘.', async () => {
    laptopDevice = await pairPage(laptop, mac, origin, { trusted: true });
    await viewsUp(laptop);
    assert.equal(await laptop.getAttribute(tid('rf'), 'data-layout'), 'laptop');
    assert.equal(await visible(laptop, tid('rf-rail')), true);
    assert.equal(await visible(laptop, tid('rf-tabs')), false);
    await laptop.click(tid('rf-rail-play'));
    for (const id of ['v6-songbar', 'v6-strips', 'v6-right', 'v6-left']) {
      assert.equal(await visible(laptop, tid(id)), true, `${id} on the laptop's stage`);
    }
    await laptop.locator(tid('v6-strips')).click({ position: { x: 5, y: 5 } }); // focus on the page, not a field
    const before = curId();
    await laptop.keyboard.press('ArrowRight');
    await until(() => curId() !== before, 5000, '→ = Next on the Mac');
    await laptop.keyboard.press('2');
    await until(() => laptop.getAttribute(tid('rf'), 'data-module').then((m) => m === 'setlist'), 2000, '2 = Setlist');
    assert.equal(await laptop.evaluate(() => window.__remote.views.perform.sidebar.tab), 'setlist');
    await laptop.keyboard.press('Control+e');
    await until(() => visible(laptop, tid('v6-edit')), 3000, '⌘E = Edit');
    await laptop.keyboard.press('Control+e');
    await until(() => visible(laptop, tid('v6-perform')), 3000, '⌘E = Perform');
    const n = mac.actions.filter((a) => a === 'panic').length;
    await laptop.keyboard.press('Control+.');
    await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, '⌘. = PANIC on the Mac');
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
    await ctlPage.click(tid('rf-tab-edit'));
    await until(() => text('rf-toast', ctlPage).then((t) => /full access to edit/.test(t)), 2000, 'Edit refused');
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

  await T('spy pass: no view read a controller or engine member the remote lacks, but the feature-detected ones',
    async () => {
      const ok = new Set([...ENGINE_DETECTED.map((k) => `engine.${k}`),
        ...CONTROLLER_DETECTED.map((k) => `controller.${k}`)]);
      for (const p of [page, laptop]) {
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
        for (const c of ['sound', 'eq', 'range', 'touch', 'sustain', 'sends', 'adv']) {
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

  // every page here comes from 127.0.0.1, one address for the server's 6-per-address cap (a phone and a laptop on a
  // real network are two): the laptop and the Control phone leave before the next pages load
  await laptop.context().close();
  await ctlPage.context().close();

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
      await page.reload();
      await until(() => text('rf-tier').then((t) => t === 'Control'), 6000, 'back');
      await page.click(tid('rf-panic')); // …and the reloaded page's first ids
      await until(() => mac.actions.filter((a) => a === 'panic').length > n, 3000, 'PANIC on the Mac');
    });

  await T('/basic/ is the D34 page; `/` with the full page on is the detector', async () => {
    const basic = await (await fetch(`${origin}/basic/`)).text();
    assert.equal(basic, fs.readFileSync(BASIC, 'utf8'));
    const det = await (await fetch(`${origin}/`)).text();
    assert.equal(det, fs.readFileSync(path.join(APP, 'remote/detect.html'), 'utf8'));
    const full = await fetch(`${origin}/full/`);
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
      let blocked = 0;
      // a socket the Mac closed mid page load: the warm-up's fetch (steps 6–7, boot.js) and the module load itself
      // (routing turns the HTTP cache off, so the module is asked for again); then the route goes, so the reloaded
      // page has its cache for the views' warm-up (preload.js)
      const pat = '**/remote/full/remote-store.js';
      const fail = (route) => route.abort('connectionreset')
        .then(() => (++blocked === 2 ? p2.unroute(pat, fail) : null));
      await p2.route(pat, fail);
      const loads = [];
      p2.on('load', () => loads.push(p2.url()));
      const { code } = await mac.info();
      await p2.goto(`${origin}/full/#p=${code}`);
      await until(() => p2.textContent(tid('rf-tier')).then((t) => t === 'Control'), 8000, 'paired after the reload');
      assert.equal(blocked, 2, 'the failed load (warm-up + module), then the reload from the network');
      assert.ok(loads.length >= 2, `reloaded (${loads.length} loads)`);
      assert.equal(await p2.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.reloaded')), null);
      await c2.close();
    });

  await T('steps 6–7: a view module that fails to load (warm-up and import) reloads the page once; the views mount',
    async () => {
      const c3 = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p3 = await c3.newPage();
      let blocked = 0;
      const pat = '**/js/views/v6/perform.js';
      // the warm-up's fetch and the import's fail; then the route goes (routing turns the HTTP cache off, and the
      // reloaded page's warm-up needs it: without it ~110 modules load 6 wide next to the WebSocket and the server
      // refuses sockets, which is what preload.js is for)
      const fail = (route) => route.abort('connectionreset')
        .then(() => (++blocked === 2 ? p3.unroute(pat, fail) : null));
      await p3.route(pat, fail);
      const loads = [];
      p3.on('load', () => loads.push(p3.url()));
      const { code } = await mac.info();
      await p3.goto(`${origin}/full/#p=${code}`);
      await until(() => loads.length >= 2, 15000, 'the one reload');
      await viewsUp(p3);
      assert.equal(blocked, 2);
      assert.equal(loads.length, 2, 'one reload, not a loop');
      assert.equal(await p3.evaluate(() => sessionStorage.getItem('worship-rig.remote.full.views-reloaded')), null);
      await c3.close();
    });

  await T('zero console errors, no HTTP ≥ 400 on any page; the Mac side saw no refused publish', async () => {
    assert.deepEqual(watched.flatMap((w) => w.errors), []);
    assert.deepEqual(watched.flatMap((w) => w.bad), []);
    assert.deepEqual(mac.errors, []);
  });
} finally {
  await browser.close();
  await mac.stop();
}

// WebKit (Safari's engine; the remote's floor is Safari / iOS 17.5, O3): a smoke run when Playwright has it here
const wkDir = process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(process.env.PLAYWRIGHT_BROWSERS_PATH)
  ? fs.readdirSync(process.env.PLAYWRIGHT_BROWSERS_PATH).find((d) => d.startsWith('webkit')) : null;
if (!wkDir) {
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

const failed = results.filter((r) => !r.ok);
if (VERBOSE && failed.length) console.log(failed.map((f) => f.name).join('\n'));
console.log(`\nremote-full: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
