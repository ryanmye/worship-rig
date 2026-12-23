#!/usr/bin/env node
// PLUGCARD (2.6, D81): the popover's card of a plugin that plays by itself (views/mini.js, shared/plugin-card.js), and
// the drone key inside its button. The Mac's side is a fake `window.rig` with miniPluginSubscribe / miniPlugin
// (app/js/native-mini/00-mini.js is tested in test/unit/native-shell/menubar.test.mjs, the Swift in tests/plugins/
// panel.swift and the self-test's plugins-play row); the bus state is theme-lib.mjs's.
//   node test/phase2/mini/cards.mjs      (run.mjs runs it too)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { FAKE_MODES, fakeState, MINI_H, MINI_W, openMini, postState } from './theme-lib.mjs';
import { THEMES } from '../../../app/js/shared/themes.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { createServer } = require(path.join(ROOT, 'server.js'));
const server = createServer({ appDir: path.join(ROOT, 'app'), port: 0 });
const { port } = await server.listen();
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const context = await browser.newContext();
const errors = [];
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

const ID = 'org.example.ambient';
const opt = (v) => ({ value: v.toLowerCase(), label: v });
const items = (over = {}) => [
  { type: 'status', id: 'status', text: 'Playing · Rain in Bm', ...over.status },
  { type: 'button', id: 'toggle', label: 'Stop', style: 'primary', pressed: true, ...over.toggle },
  { type: 'choice', id: 'mood', label: 'Mood', value: 'rain', options: ['Rain', 'Night', 'Still'].map(opt),
    ...over.mood },
  { type: 'slider', id: 'pad', label: 'Pad', min: 0, max: 1.5, step: 0.05, value: 1, valueText: '100 %', ...over.pad },
];
const plug = (over = {}) => ({ id: ID, title: 'Ambient', name: 'Ambient', state: 'running', canStart: false, why: '',
  play: 'playing', items: items(), ...over });

const page = await openMini(context, origin, { state: null, onPage: (p) => {
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p.on('pageerror', (e) => errors.push(String(e)));
}, before: (p) => p.addInitScript(() => {
  window.__cmds = [];
  window.rig = {
    miniPluginSubscribe(cb) { window.__push = cb; return () => {}; },
    miniPlugin(m) { window.__cmds.push(m); },
  };
}) });
const state = (o) => postState(page, fakeState({ nModes: 3, ...o }));
await state();
await page.waitForFunction(() => document.getElementById('mini').dataset.state === 'live');
let open = 0;
const push = (list, o = {}) => page.evaluate((m) => window.__push(m), { open: o.open ?? open, ack: o.ack ?? 0, list });
const show = (list) => { open += 1; return push(list); };
const cmds = () => page.evaluate(() => window.__cmds.splice(0));
const tid = (id) => page.locator(`[data-testid="${id}"]`);
const view = () => page.evaluate(() => document.getElementById('mini').dataset.view);
/** Out of the popover, overflowing, a target under 44 px, or something in a button on or past its edge. */
const problems = () => page.evaluate(([W, H]) => {
  const out = [];
  const live = document.querySelector('.mini-live');
  if (live.scrollHeight > live.clientHeight + 1) out.push(`overflows ${live.scrollHeight} > ${live.clientHeight}`);
  const seen = (e) => e.getClientRects().length > 0;
  for (const e of live.querySelectorAll('*')) {
    const r = e.getBoundingClientRect();
    if (seen(e) && (r.left < -0.5 || r.top < -0.5 || r.right > W + 0.5 || r.bottom > H + 0.5)) {
      out.push(`${e.className} outside`);
    }
  }
  const card = document.querySelector('.mini-card');
  if (seen(card) && card.scrollHeight > card.clientHeight + 1) out.push(`the card overflows ${card.scrollHeight}`);
  for (const b of live.querySelectorAll('button, [role="slider"]')) {
    if (!seen(b)) continue;
    const r = b.getBoundingClientRect();
    if (!b.classList.contains('sheet-done') && (r.height < 43.5 || r.width < 43.5)) {
      out.push(`${b.className} ${r.width}×${r.height}`);
    }
    for (const c of b.querySelectorAll('span, i')) {
      const k = c.getBoundingClientRect();
      if (k.width && !c.closest('.mf-track')
        && (k.left < r.left + 1 || k.right > r.right - 1 || k.top < r.top || k.bottom > r.bottom)) {
        out.push(`"${c.textContent}" over the edge of ${b.dataset.testid || b.className}`);
      }
    }
  }
  const main = document.querySelector('[data-testid="mini-master"]').getBoundingClientRect();
  for (const m of live.querySelectorAll('.mode')) {
    if (seen(m) && m.getBoundingClientRect().bottom > main.top) out.push('a mode over Master');
  }
  return out;
}, [MINI_W, MINI_H]);

try {
  await T('no plugin plays: the popover is as it was, with no switch', async () => {
    await show([]);
    assert.equal(await tid('mini-views').isVisible(), false);
    assert.equal(await view(), 'songs');
    assert.equal(await tid('mini-mode-0').isVisible(), true);
    assert.deepEqual(await cmds(), [{ do: 'shown', id: '' }], 'no card shows');
    // the self-test's plugins-off row wants the same: no plugin, none of the plugins' files
    const files = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
    assert.deepEqual(files.filter((f) => f.includes('plugin')), []);
  });

  await T('drone key: Bm, F♯m and B♭m stay inside their button, in every theme; long song names stay off Master', async () => {
    for (const theme of THEMES.map((t) => t.id)) {
      for (const droneKey of ['Bm', 'F♯m', 'B♭m', 'Bbm', 'F#m']) {
        await state({ theme, droneKey, nModes: 4, current: { id: 'x', key: 'F♯m',
          name: 'A song with a very long name that goes on over two lines' } });
        await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
        await page.evaluate(() => document.fonts.ready);
        assert.deepEqual(await problems(), [], `${theme} ${droneKey}`);
      }
    }
    await state({ theme: 'classic' });
  });

  await T('a plugin plays: opens on its card; mood, words, Stop and slider; Master, Fade and Panic stay', async () => {
    await show([plug()]);
    await tid('mini-card').waitFor(); // plugin-card.js comes with the first card
    assert.equal(await view(), 'plugin');
    assert.deepEqual(await cmds(), [{ do: 'shown', id: ID }]);
    assert.equal(await tid('mini-card-mood').textContent(), 'Rain');
    assert.equal(await tid('mini-card-status').textContent(), 'Playing · Rain in Bm');
    assert.equal(await tid('mini-card-toggle').textContent(), 'Stop');
    assert.equal(await tid('mini-card-pad').getAttribute('aria-valuetext'), '100 %');
    assert.equal(await tid('mini-mode-0').isVisible(), false);
    assert.equal(await tid('mini-current').isVisible(), false);
    for (const id of ['mini-master', 'mini-fade', 'mini-panic', 'mini-drone']) {
      assert.equal(await tid(id).isVisible(), true, id);
    }
    assert.deepEqual(await problems(), []);
    await page.keyboard.press('2'); // the modes' numbers are the modes' in sight
    assert.equal(await page.evaluate(() => window.__mini.sent.some((c) => c.type === 'selectMode')), false);
  });

  await T('input: next and previous mood round the end, Stop; an echo older than the last press changes nothing', async () => {
    await tid('mini-card-mood-prev').click();
    await tid('mini-card-mood-prev').click();
    assert.equal(await tid('mini-card-mood').textContent(), 'Night', 'drawn at once');
    const sent = await cmds();
    assert.deepEqual(sent.map((c) => [c.do, c.id, c.item, c.value]),
      [['input', ID, 'mood', 'still'], ['input', ID, 'mood', 'night']]);
    await push([plug({ items: items({ mood: { value: 'still' } }) })], { ack: sent[0].n });
    assert.equal(await tid('mini-card-mood').textContent(), 'Night', 'the first press coming back');
    await push([plug({ items: items({ mood: { value: 'rain' } }) })], { ack: sent[1].n });
    assert.equal(await tid('mini-card-mood').textContent(), 'Rain', 'the plugin has the last word');
    await tid('mini-card-toggle').click();
    const [stop] = await cmds();
    assert.deepEqual([stop.do, stop.item, 'value' in stop], ['input', 'toggle', false]);
  });

  await T('the slider: a tap does nothing, a drag sends on its steps (the last value always), a push never moves it', async () => {
    const box = await tid('mini-card-pad').boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.click(box.x + box.width - 20, y);
    assert.deepEqual(await cmds(), []);
    await page.mouse.move(box.x + 200, y);
    await page.mouse.down();
    for (let dx = 10; dx <= 60; dx += 10) await page.mouse.move(box.x + 200 - dx, y);
    await push([plug()], { ack: 1e6 });
    const held = await tid('mini-card-pad').getAttribute('aria-valuenow');
    assert.notEqual(held, '1', 'a push while it is held leaves it');
    await page.mouse.up();
    const sent = await cmds();
    assert.equal(String(sent.at(-1).value), held);
    assert.ok(sent.every((c) => Math.abs(c.value * 20 - Math.round(c.value * 20)) < 1e-9), JSON.stringify(sent));
  });

  await T('the switch: to the songs and back; a mode is one tap; 4 modes fit; the drone keys too', async () => {
    await push([plug()], { ack: 1e6 });
    await tid('mini-view-songs').click();
    assert.equal(await view(), 'songs');
    assert.deepEqual(await cmds(), [{ do: 'shown', id: '' }]);
    for (const nModes of [2, 3, 4, 6]) {
      await state({ nModes });
      await page.waitForFunction((n) => document.querySelectorAll('.mode').length === n, nModes);
      assert.deepEqual(await problems(), [], `${nModes} modes`);
    }
    await tid('mini-drone-keys').click();
    assert.deepEqual(await problems(), [], 'drone keys');
    await tid('mini-view-0').click();
    assert.equal(await tid('mini-drone-sheet').isVisible(), false);
    await tid('mini-drone-keys').click();
    assert.deepEqual(await problems(), [], 'drone keys over the card');
    await page.keyboard.press('Escape');
    await tid('mini-view-songs').click();
    await tid('mini-mode-1').click();
    assert.equal(await page.evaluate(() => window.__mini.sent.at(-1).id), FAKE_MODES[1].id);
    await push([plug({ items: items({ status: { text: 'Playing · Night in D' } }) })]);
    assert.equal(await view(), 'songs', 'news never changes the view');
    await cmds();
  });

  await T('paused by the player, stopped: the card stays and says so; the next opening is on the songs', async () => {
    await show([plug()]);
    await push([plug({ play: 'paused', items: items({ status: { text: 'Paused while you play' },
      toggle: { label: 'Start', pressed: false } }) })]);
    assert.equal(await view(), 'plugin');
    assert.match(await tid('mini-view-0').getAttribute('aria-label'), /paused while you play/);
    assert.equal(await tid('mini-card-toggle').textContent(), 'Start');
    // its run ended (Settings' Stop, a crash): Rig's own words and Start
    await push([plug({ state: 'stopped', canStart: true, play: 'stopped', items: undefined })]);
    assert.equal(await tid('mini-card-words').textContent(), 'Ambient isn’t running');
    await cmds();
    await tid('mini-card-start').click();
    assert.deepEqual(await cmds(), [{ do: 'start', id: ID }]);
    await show([plug({ play: 'paused' })]);
    assert.equal(await view(), 'songs', 'it isn’t playing');
    await push([]);
    assert.equal(await tid('mini-views').isVisible(), false, 'gone: no switch');
  });

  await T('a plugin without a panel: its state and Stop; without words of its own, "Paused while you play"', async () => {
    await show([plug({ items: undefined })]);
    assert.equal(await tid('mini-card-words').textContent(), 'Playing');
    await cmds();
    await tid('mini-card-stop').click();
    assert.deepEqual(await cmds(), [{ do: 'stop', id: ID }]);
    await push([plug({ play: 'paused', items: items().slice(1, 3) })]);
    assert.equal(await tid('mini-card-words').textContent(), 'Paused while you play');
  });

  await T('two that play, long and unclean texts, four sliders, in every theme: nothing out of place, no markup', async () => {
    const long = 'Playing, slowly, through a great many chords, and going on for longer than there is room for. '.repeat(2);
    const wide = plug({ id: 'org.example.wide', title: 'WWWWWWWWWWWW', items: [
      { type: 'status', id: 's', text: `<img src=x onerror=alert(1)>${long}` },
      { type: 'button', id: 'b', label: 'W'.repeat(40), style: 'primary' },
      { type: 'toggle', id: 't', label: 'W'.repeat(40), value: true },
      { type: 'choice', id: 'c', label: 'W'.repeat(40), value: null, options: ['W'.repeat(24), 'B'].map(opt) }] });
    const four = plug({ id: 'org.example.four', title: 'Four', items: [1, 2, 3, 4].map((n) => (
      { type: 'slider', id: `l${n}`, label: 'W'.repeat(40), min: 0, max: 1, value: 0.5, valueText: 'W'.repeat(40) })) });
    for (const theme of THEMES.map((t) => t.id)) {
      await state({ theme });
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
      await page.evaluate(() => document.fonts.ready);
      await show([wide, four, plug()]);
      assert.equal(await view(), 'plugin');
      assert.deepEqual(await problems(), [], `${theme}: long texts`);
      assert.equal(await page.locator('.mini-card img').count(), 0);
      await tid('mini-view-1').click();
      assert.deepEqual(await problems(), [], `${theme}: four sliders`);
    }
    assert.equal(await page.locator('.view-btn').count(), 4);
  });

  await T('LEAN (D95): 48 moods: the name opens a list over the card, a tap picks one, Esc and Done close it', async () => {
    const many = Array.from({ length: 48 }, (_, i) => `Mood number ${i + 1}`);
    const long = (over) => plug({ items: items({ mood: { options: many.map(opt), value: opt(many[30]).value, ...over } }) });
    for (const theme of THEMES.map((t) => t.id)) {
      await state({ theme });
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
      await show([long()]);
      assert.deepEqual(await problems(), [], `${theme}: closed`);
      await tid('mini-card-mood-list').click();
      assert.equal(await tid('mini-pick').isVisible(), true);
      const seen = await page.evaluate(() => {
        const g = document.querySelector('.pick-grid').getBoundingClientRect();
        const b = [...document.querySelectorAll('.pick-b')];
        const on = b.find((x) => x.getAttribute('aria-pressed') === 'true');
        const r = on.getBoundingClientRect();
        const s = document.querySelector('.pick-sheet').getBoundingClientRect();
        return { n: b.length, on: on.textContent, inside: r.top >= g.top - 1 && r.bottom <= g.bottom + 1,
          tall: Math.min(...b.map((x) => x.getBoundingClientRect().height)), focus: document.activeElement === on,
          wide: b.every((x) => x.getBoundingClientRect().right <= s.right), page: document.scrollingElement.scrollTop };
      });
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `popover-48-${theme}.png`) });
      assert.deepEqual({ ...seen, tall: seen.tall >= 43.5 },
        { n: 48, on: 'Mood number 31', inside: true, tall: true, focus: true, wide: true, page: 0 }, theme);
      await page.keyboard.press('Escape');
      assert.equal(await tid('mini-pick').isVisible(), false);
    }
    await cmds();
    await tid('mini-card-mood-list').click();
    await page.locator('.pick-b', { hasText: /^Mood number 48$/ }).click();
    assert.equal(await tid('mini-pick').isVisible(), false);
    assert.equal(await tid('mini-card-mood').textContent(), 'Mood number 48');
    assert.deepEqual((await cmds()).map((c) => [c.do, c.item, c.value]), [['input', 'mood', opt(many[47]).value]]);
    await tid('mini-card-mood-next').click(); // the arrows are still there, round the end
    assert.equal(await tid('mini-card-mood').textContent(), 'Mood number 1');
    // the plugin moves on by itself while the list is open: the mark follows; a stop closes it
    await tid('mini-card-mood-list').click();
    await push([long({ value: opt(many[2]).value })], { ack: 99 });
    assert.equal(await page.locator('.pick-b[aria-pressed="true"]').textContent(), 'Mood number 3');
    await tid('mini-pick').locator('.sheet-done').click();
    assert.equal(await tid('mini-pick').isVisible(), false);
    await tid('mini-card-mood-list').click();
    await push([{ ...long(), state: 'stopped', play: 'stopped', canStart: true, items: [] }], { ack: 99 });
    assert.equal(await tid('mini-pick').isVisible(), false);
    // a short choice has no list
    await show([plug()]);
    assert.equal(await tid('mini-card-mood-list').count(), 0);
  });

  await T('without the Mac’s cards (Electron, a browser): no switch, no error', async () => {
    const p = await openMini(await browser.newContext(), origin, {
      onPage: (x) => x.on('pageerror', (e) => errors.push(String(e))) });
    assert.equal(await p.locator('[data-testid="mini-views"]').isVisible(), false);
    assert.equal(await p.locator('[data-testid="mini-mode-0"]').isVisible(), true);
  });

  await T('zero console errors', async () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
  await server.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\nmini cards: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
