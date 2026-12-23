#!/usr/bin/env node
// PHONECARD (Rig 2.7, D92): a playing plugin's card on the basic remote page, against the real server (rig-remote-dev)
// with a small stand-in for the Mac app (fake-plugin.mjs). Who may press, the limits and the leases are tested in
// native/core/tests/hostkit/test_remote_plugins.cpp, the Mac app's side in native/apple/tests/plugins/panel.swift.
//   node test/phase2/remote/cards.mjs      (run.mjs runs it too)   SHOTS=<dir>: screenshots there
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as pw from 'playwright';
import { launch, skippedNote } from '../pw-browser.mjs';
import { BASIC, findDevHost, sleep, until } from '../remote-full/fake-mac.mjs';
import { fakePlugin, ID } from './fake-plugin.mjs';

const SHOTS = process.env.SHOTS || '';
const results = [];
let browser = null;
const ONLY = new RegExp(process.env.RIG_ONLY || ''); // only the tests whose names match
const T = async (name, fn) => {
  if (!ONLY.test(name)) return;
  try {
    for (const c of browser.contexts()) await c.close(); // a failed test's phones: the server takes four at a time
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
browser = await launch(pw);
const errors = [];

/** The Mac: the server, the bus state and the plugin. */
async function mac(o = {}) {
  const child = spawn(bin, ['--page', BASIC, '--any-port'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const send = (l) => child.stdin.write(`${l}\n`);
  const plug = fakePlugin(send);
  const cmds = [];
  let info = null;
  let port = 0;
  readline.createInterface({ input: child.stdout }).on('line', (l) => {
    if (l.startsWith('ready ')) port = Number(l.slice(6));
    else if (l.startsWith('info ')) info = JSON.parse(l.slice(5));
    else if (l.startsWith('cmd ')) cmds.push(JSON.parse(l.slice(4)).type);
    else if (l.startsWith('plugin ')) plug.take(l.slice(7));
    else if (l.startsWith('error ')) errors.push(l);
  });
  await until(() => port, 5000, 'rig-remote-dev');
  const state = (over = {}) => send(`state ${JSON.stringify({
    v: 1, current: { id: 'a', name: 'Goodness of God', key: 'A' }, modes: [], master: 1, masterDb: 0, droneOn: false,
    droneKey: 'A', audio: 'running', latencyMs: 5, midi: { connected: false, name: null }, lowResource: false,
    recording: false, windowVisible: true, memoryMB: null, locked: false, scene: { n: 0, count: 3, name: 'Verse' },
    ...over })}`);
  state();
  plug.set(o.plugin || {});
  return { send, plug, cmds, state, port, async code() {
    info = null;
    send('info');
    return (await until(() => info, 3000, 'info')).code;
  }, async stop() {
    child.kill('SIGKILL');
    await sleep(50);
  } };
}
async function phone(m, o = {}) {
  const ctx = await browser.newContext({ viewport: o.viewport || { width: 390, height: 700 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (x) => x.type() === 'error' && !o.offline && errors.push(x.text()));
  if (o.noWebSocket) await page.addInitScript(() => { window.WebSocket = undefined; });
  const frames = [];
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => frames.push(String(f.payload)));
    ws.on('framesent', (f) => frames.push(`> ${f.payload}`));
  });
  if (o.route) await o.route(page);
  await page.goto(`http://127.0.0.1:${m.port}/#p=${await m.code()}`);
  await page.waitForFunction(() => /^Connected/.test(document.getElementById('status').textContent), null, { timeout: 8000 });
  await sleep(120); // the answer to its one question
  return { ctx, page, frames };
}
const shown = (page, id) => page.$eval(`#${id}`, (e) => e.getClientRects().length > 0);
const tabs = (page) => page.$$eval('#views button', (l) => l.map((b) => [b.textContent, b.getAttribute('aria-pressed'),
  b.firstChild.className.replace('mark ', '')].join('|')));
const tab = (page, name) => page.locator('#views button', { hasText: name });
/** The card in one line: mood · words · buttons · level. */
const card = (page) => page.evaluate(() => [...document.querySelectorAll('#card .name, #card .words, #card .row .btn, #card .wide, #card .val')]
  .map((e) => e.textContent + (e.disabled ? ' (off)' : '')).join(' · '));
const waitCard = (page, want, ms = 3000) => until(async () => {
  const c = await card(page);
  return want instanceof RegExp ? want.test(c) : c === want;
}, ms, `the card ${want}`).catch(async (e) => { throw new Error(`${e.message}; it is “${await card(page)}”`); });
/** What the card shows in the very turn the control's own handler ends, before an answer of the Mac can change it. */
const drawn = async (page, loc) => {
  await page.evaluate(() => {
    const read = () => document.querySelector('#card .name')?.textContent;
    const was = read();
    window.__drew = null;
    const o = new MutationObserver(() => { if (window.__drew === null && read() !== was) { window.__drew = read(); o.disconnect(); } });
    o.observe(document.getElementById('card'), { childList: true, subtree: true, characterData: true });
  });
  await loc.tap();
  return until(() => page.evaluate(() => window.__drew), 2000, 'drawn at once');
};
const inputs = (m) => m.plug.got.splice(0).filter((x) => x.do !== 'open')
  .map((x) => [x.do, x.item, x.value, x.seen].filter((v) => v !== undefined).join(' '));
const shot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
/** Swipe on the slider with one finger (touch events, as a phone sends them). */
const swipe = (page, dx, dy = 0) => page.evaluate(async ([x, y]) => {
  const el = document.querySelector('.slide');
  const r = el.getBoundingClientRect();
  const at = (f) => ({ identifier: 4, target: el, clientX: r.left + r.width / 2 + x * f, clientY: r.top + 20 + y * f });
  const fire = (type, f) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    e.changedTouches = [at(f)];
    el.dispatchEvent(e);
  };
  fire('touchstart', 0);
  for (let i = 1; i <= 20; i++) {
    fire('touchmove', i / 20);
    await new Promise((s) => setTimeout(s, 20));
  }
  fire('touchend', 1);
}, [dx, dy]);

const m = await mac({ plugin: { able: false } });
try {
  await T('no plugin that plays: the page is 2.6’s; one question, one answer, nothing else', async () => {
    const { ctx, page, frames } = await phone(m);
    assert.equal(await shown(page, 'views'), false);
    assert.equal(await shown(page, 'songs'), true);
    m.state({ current: { id: 'b', name: 'Way Maker', key: 'E' } });
    await page.waitForFunction(() => document.getElementById('song').textContent === 'Way Maker');
    const about = frames.filter((f) => f.includes('plugin'));
    assert.equal(about.length, 2, about.join('\n'));
    assert.match(about[0], /^> .*"do":"list"/);
    assert.match(about[1], /"ok":true,"ret":\{"plugins":\[\]\}/);
    assert.deepEqual(m.plug.got, []);
    await ctx.close();
  });

  await T('nothing plays: the switch is there, the songs show, the Mac hears nothing; opened, Start starts it', async () => {
    m.plug.set({ able: true });
    const { ctx, page, frames } = await phone(m);
    assert.deepEqual(await tabs(page), ['Songs|true|stopped', 'Ambient|false|stopped']);
    assert.equal(await shown(page, 'songs'), true);
    assert.deepEqual(m.plug.got, []);
    assert.ok(!frames.some((f) => f.startsWith('{"seq"') && f.includes('plugins')), 'no card in the view');
    await shot(page, 'phone-songs');
    await tab(page, 'Ambient').tap();
    await waitCard(page, 'Rain · Stopped · Start · 100 %');
    assert.deepEqual(m.plug.got.splice(0), [{ do: 'open', ids: [ID] }]);
    assert.equal(await shown(page, 'songs'), false);
    assert.equal(await shown(page, 'drone'), true, 'the drone and PANIC stay');
    assert.equal(await shown(page, 'panic'), true);
    await shot(page, 'phone-stopped');
    await page.locator('#card .row .btn').tap();
    await waitCard(page, 'Rain · Playing · Rain in Bm · Stop · 100 %');
    assert.deepEqual(inputs(m), ['input toggle false']);
    assert.deepEqual(await tabs(page), ['Songs|false|stopped', 'Ambient|true|playing']);
    await shot(page, 'phone-playing');
    // back to the songs: the card is closed, the switch still says that it plays
    await tab(page, 'Songs').tap();
    await until(() => m.plug.open.length === 0, 2000, 'closed');
    assert.deepEqual(await tabs(page), ['Songs|true|stopped', 'Ambient|false|playing']);
    await ctx.close();
  });

  await T('a page loaded while it plays opens on the card; the mood goes round the end; the level by a swipe', async () => {
    const { ctx, page } = await phone(m);
    await waitCard(page, /^Rain/);
    m.plug.got.splice(0);
    await page.locator('#card .pick .btn').first().tap();
    assert.match(await card(page), /^Royal court/, 'drawn at once');
    await waitCard(page, 'Royal court · Playing · Royal court in Bm · Stop · 100 %');
    await page.locator('#card .pick .btn').nth(1).tap();
    await page.locator('#card .pick .btn').nth(1).tap();
    await waitCard(page, /^Morning · Playing · Morning/);
    assert.deepEqual(inputs(m), ['input mood royal-court', 'input mood rain', 'input mood morning']);
    const w = await page.$eval('.slide', (e) => e.offsetWidth);
    await swipe(page, -w / 3);
    await until(() => m.plug.st.pad < 0.7, 2000, 'the level');
    const sent = inputs(m);
    assert.ok(sent.length >= 2 && sent.length <= 6, `at most 8 a second: ${sent.length}`);
    await waitCard(page, new RegExp(`${Math.round(m.plug.st.pad * 100)} %$`));
    await swipe(page, 4, 80); // up or down is a scroll
    await sleep(150);
    assert.deepEqual(inputs(m), []);
    await ctx.close();
  });

  await T('LEAN (D95): 48 moods: the phone’s own list lies over the name; five have none', async () => {
    const few = m.plug.st.moods;
    const { ctx, page } = await phone(m);
    try {
      await waitCard(page, /^Morning/);
      assert.equal(await page.locator('#card select').count(), 0);
      m.plug.set({ moods: [...few, ...Array.from({ length: 43 }, (_, i) => `Mood ${i + 6}`)] });
      await until(() => page.locator('#card select').count(), 3000, 'the list');
      m.plug.got.splice(0);
      const box = await page.locator('#card select').boundingBox();
      assert.ok(box.height >= 44 && box.width >= 100 && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
      assert.equal(await page.$eval('#card select', (e) => `${e.options.length} ${e.selectedOptions[0].text}`), '48 Morning');
      await page.selectOption('#card select', { label: 'Mood 40' });
      await waitCard(page, /^Mood 40 · Playing · Mood 40/);
      await page.locator('#card .pick .btn').nth(1).tap();
      await waitCard(page, /^Mood 41 · Playing · Mood 41/);
      assert.deepEqual(inputs(m), ['input mood mood-40', 'input mood mood-41']);
      await shot(page, 'phone-48');
    } finally {
      m.plug.set({ moods: few, mood: 'morning' }); // as it was, for the tests after this one
      await ctx.close();
    }
  });

  await T('what the Mac refuses comes back; a Stop that is a Start by now does nothing', async () => {
    const { ctx, page } = await phone(m);
    await waitCard(page, /^Morning/);
    m.plug.set({ refuse: true });
    assert.equal(await drawn(page, page.locator('#card .pick .btn').nth(1)), 'Night');
    await waitCard(page, /^Morning/);
    m.plug.set({ refuse: false });
    m.plug.got.splice(0);
    // the other phone stopped it, and this one hasn't heard yet
    m.plug.st.play = 'stopped';
    await page.locator('#card .row .btn').tap();
    await waitCard(page, 'Morning · Stopped · Start · ' + `${Math.round(m.plug.st.pad * 100)} %`);
    assert.deepEqual(inputs(m), ['input toggle true']);
    assert.equal(m.plug.st.play, 'stopped');
    await ctx.close();
  });

  await T('paused by the player, stopped, not running, starting; gone', async () => {
    m.plug.set({ play: 'playing', mood: 'rain', pad: 1 });
    const { ctx, page } = await phone(m);
    await waitCard(page, /Playing/);
    m.plug.set({ play: 'paused' });
    await waitCard(page, 'Rain · Paused while you play. Back when you stop. · Stop · 100 %');
    assert.deepEqual((await tabs(page))[1], 'Ambient|true|paused');
    await shot(page, 'phone-paused');
    m.plug.set({ list: [{ type: 'button', id: 'toggle', label: 'Stop', pressed: true }] });
    await waitCard(page, 'Paused while the keys are played · Stop');
    m.plug.set({ list: null, state: 'stopped', play: 'stopped', canStart: true });
    await waitCard(page, 'Ambient isn’t running · Start');
    await shot(page, 'phone-not-running');
    m.plug.set({ canStart: false, why: 'Pause all plugins is on (Settings › Plugins)' });
    await waitCard(page, 'Ambient isn’t running · Pause all plugins is on (Settings › Plugins)');
    m.plug.set({ canStart: true, why: '' });
    await waitCard(page, /Start$/);
    m.plug.got.splice(0);
    await page.locator('#card .wide').tap();
    await waitCard(page, 'Rain · Stopped · Start · 100 %');
    assert.deepEqual(inputs(m), ['start']);
    m.plug.set({ state: 'starting' });
    await waitCard(page, 'Ambient is starting…');
    m.plug.set({ state: 'running', able: false });
    await until(async () => await shown(page, 'songs') && !(await shown(page, 'views')), 3000, 'the songs');
    m.plug.set({ able: true });
    await ctx.close();
  });

  await T('Perform Lock: the card shows, every control on it is off, the server refuses a made-up press', async () => {
    m.plug.set({ state: 'running', play: 'playing', mood: 'rain' });
    const { ctx, page } = await phone(m);
    await waitCard(page, /Stop/);
    m.state({ locked: true });
    await waitCard(page, 'Rain · Playing · Rain in Bm · Stop (off) · 100 %');
    assert.deepEqual(await page.$$eval('#card button', (l) => l.map((b) => b.disabled)), [true, true, true]);
    await shot(page, 'phone-locked');
    m.plug.got.splice(0);
    await swipe(page, 90);
    const r = await page.evaluate(async (id) => (await fetch('/api/cmd', { method: 'POST',
      headers: { 'X-Rig-Token': localStorage.getItem('worship-rig.remote.token'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd: 'plugin', id: 'x1', do: 'input', plugin: id, item: 'toggle' }) })).json(), ID);
    assert.deepEqual(r, { id: 'x1', ok: false, error: 'locked' });
    assert.deepEqual(inputs(m), []);
    m.state();
    await waitCard(page, /Stop · /);
    await ctx.close();
  });

  await T('no WebSocket: the card works over polling too', async () => {
    m.plug.set({ able: true, state: 'running', play: 'playing', mood: 'rain' });
    const { ctx, page } = await phone(m, { noWebSocket: true });
    await waitCard(page, /^Rain/);
    m.plug.got.splice(0);
    await page.locator('#card .pick .btn').nth(1).tap();
    await waitCard(page, /^Morning · Playing · Morning/);
    assert.deepEqual(inputs(m), ['input mood morning']);
    await tab(page, 'Songs').tap(); // it has no socket: left open, its card would be open for 30 s more
    await until(() => m.plug.open.length === 0, 2000, 'closed');
    await ctx.close();
  });

  await T('names from a plugin are text; no control under 44 px, nothing over the edge, PANIC free (4 sizes)', async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    m.plug.set({ mood: 'rain', status: `${evil} and a line of words that goes on for a while, to the third line`,
      extra: [{ id: 'b', title: 'A <b>bed</b>', name: evil, state: 'running', play: 'playing' }] });
    for (const [width, height] of [[320, 460], [375, 553], [390, 700], [820, 1180]]) {
      const { ctx, page } = await phone(m, { viewport: { width, height } });
      await waitCard(page, /^Rain/);
      const bad = await page.evaluate(() => {
        const out = [];
        for (const e of document.querySelectorAll('#ctl button, #ctl .slide')) {
          const r = e.getBoundingClientRect();
          if (!r.width) continue;
          if (r.height < 43.5 || r.width < 43.5) out.push(`${e.textContent}: ${r.width} × ${r.height}`);
          if (r.left < 0 || r.right > innerWidth) out.push(`${e.textContent} over the edge`);
        }
        const p = document.getElementById('panic').getBoundingClientRect();
        if (document.elementFromPoint(p.left + 20, p.bottom - 3).id !== 'panic') out.push('PANIC is covered');
        if (document.querySelectorAll('img, b').length || window.__pwned) out.push('markup');
        if (document.getElementById('ctl').scrollWidth > innerWidth) out.push('scrolls sideways');
        return out;
      });
      assert.deepEqual(bad, [], `${width}x${height}`);
      if (width === 820) await shot(page, 'ipad-two-plugins');
      if (width === 320) await shot(page, 'small-phone');
      await ctx.close();
    }
    m.plug.set({ status: '', extra: null });
  });

  await T('hidden, a page closes its card at the Mac; seen again, it opens it', async () => {
    m.plug.set({ able: true, state: 'running', play: 'playing', mood: 'rain' });
    await until(() => m.plug.open.length === 0, 2000, 'the phones above gone, their cards closed');
    const { ctx, page } = await phone(m);
    await until(() => m.plug.open.length === 1, 2000, 'open');
    const hide = (v) => page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
      document.dispatchEvent(new Event('visibilitychange'));
    }, v);
    await hide('hidden');
    await until(() => m.plug.open.length === 0, 2000, 'closed');
    await hide('visible');
    await until(() => m.plug.open.length === 1, 2000, 'open again');
    await waitCard(page, /^Rain/);
    await ctx.close();
  });

  await T('a Mac before 2.7: its “bad-command” is taken in silence, no switch', async () => {
    const { ctx, page } = await phone(m, { route: (p) => p.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((x) => {
        const c = JSON.parse(x);
        if (c.cmd === 'plugin') ws.send(JSON.stringify({ id: c.id, ok: false, error: 'bad-command' }));
        else server.send(x);
      });
      server.onMessage((x) => ws.send(x.replace(/,"plugins":\{.*\}(?=\}$)/, '')));
    }) });
    assert.equal(await shown(page, 'views'), false);
    assert.equal(await page.$eval('#note', (e) => e.textContent), '');
    assert.equal(await shown(page, 'songs'), true);
    await ctx.close();
  });

  await T('the Mac asleep, and a lost connection: the card says so and presses nothing', async () => {
    for (const asleep of [true, false]) {
      const x = await mac({ plugin: { play: 'playing' } });
      const { ctx, page } = await phone(x, { offline: true });
      await waitCard(page, /Stop · /);
      if (asleep) {
        x.plug.set({ asleep: true });
        await waitCard(page, 'Rain · The Mac is asleep. · Stop (off) · 100 %');
      }
      await x.stop();
      await page.waitForFunction(() => document.getElementById('status').textContent === 'Reconnecting…');
      await waitCard(page, asleep ? 'Rain · The Mac is asleep. · Stop (off) · 100 %'
        : 'Rain · No connection to the Mac. What plays there may still be playing. · Stop (off) · 100 %');
      await shot(page, asleep ? 'phone-asleep' : 'phone-no-connection');
      await ctx.close();
    }
  });

  await T('no page errors', () => assert.deepEqual(errors, []));
} finally {
  await m.stop();
  await browser.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\nremote cards: ${results.length - failed}/${results.length} passed${skippedNote()}`);
process.exit(failed ? 1 : 0);
