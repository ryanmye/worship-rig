// PANELS (2.2, plugin API 1.1; PANEL.md, CONTRACT_CHANGES "PANELS (2.2)"): a plugin's own tab in Perform's sidebar.
// Run from run.mjs on its page; UI6_ONLY=PANELS runs just these. The page is the Chrome one, so main.js installs
// nothing: each test installs app/js/plugin-panels.js itself, with a fake __rigShell that answers like the Mac's
// RigPluginPanels.swift (`pluginPanels` → {panels, items}; the push hooks shell.pluginPanels / shell.pluginPanel),
// and reads what the page sent back (pluginPanelInput / pluginPanelShown / pluginPanelStart).
//   - the tab: added at the end, shown; the header names the plugin; panel.shown on open / close
//   - every item type, as plain text, with 44 px targets; input from each control (slider ≤ 20 a second, its last
//     value always sent); focus never left in the panel, Space never sends input
//   - panel.update in place; a set the page's own check refuses changes nothing
//   - Perform Lock: a tap does nothing, a hold does; the slider and the long choice are frozen
//   - not running: "isn't running", Start (pluginPanelStart) or why
//   - a removed tab keeps its place and its hidden choice; 9 tabs fit the 280 px default; a remount gets them back
//   - screenshots (1440×900, Daylight Day + Sanctuary) → PANELS_SHOTS (default: the suite's screenshots folder)
import path from 'node:path';
import fs from 'node:fs';

const ID = 'com.example.hello';
const MOD = `plugin:${ID}`;
const TAB = { id: ID, title: 'Hello', name: 'Hello Panel', state: 'running', canStart: false, why: '' };
const OPTS7 = ['C', 'D', 'E', 'F', 'G', 'A', 'B'].map((k, i) => ({ value: i, label: k }));
/** One of every type (what the screenshots show). */
const ITEMS = [
  { type: 'heading', text: 'Mood' },
  { type: 'status', id: 'st', text: 'Playing: Rain' },
  { type: 'choice', id: 'mood', label: 'Mood', value: 'rain',
    options: [{ value: 'rain', label: 'Rain' }, { value: 'night', label: 'Night' }, { value: 'sea', label: 'Sea' }] },
  { type: 'toggle', id: 'birds', label: 'Birds', value: true },
  { type: 'slider', id: 'level', label: 'Level', min: 0, max: 1, step: 0.01, value: 0.5, valueText: '50 %' },
  { type: 'choice', id: 'key', label: 'Key', value: 2, options: OPTS7 },
  { type: 'row', items: [{ type: 'button', id: 'prev', label: 'Back' }, { type: 'button', id: 'next', label: 'Next',
    style: 'primary' }] },
  { type: 'button', id: 'fade', label: 'Fade out' },
  { type: 'text', id: 'note', text: '<b>Plain</b> text only', tone: 'muted' },
];

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, hold, assert, SHOTS}
 */
export async function panelsTests(x) {
  const { T, page, ev, until, tid, assert } = x;
  /** run.mjs's hold() on a control scrolled into view first (the sample panel is taller than the sidebar). */
  const hold = async (sel) => {
    await page.locator(sel).scrollIntoViewIfNeeded();
    await x.hold(sel);
  };
  const shots = process.env.PANELS_SHOTS ? path.resolve(process.env.PANELS_SHOTS) : x.SHOTS;
  fs.mkdirSync(shots, { recursive: true });

  const toPerform = async () => {
    await ev(() => window.__rig.ctx.closeSettings?.());
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform' && !document.body.classList.contains('settings-open'));
    await ev(() => {
      const { store } = window.__rig;
      if (store.get().settings.performLock) store.set('settings.performLock', false);
    });
  };
  /** Install plugin-panels.js with a fake shell whose `pluginPanels` answers `answer`; true when it installed. */
  const install = (answer, platform = 'macos') => ev(async ({ a, platform }) => {
    window.__pp?.api?.destroy();
    const calls = [];
    const shell = {
      call(m, b) {
        calls.push([m, b === undefined ? null : JSON.parse(JSON.stringify(b))]);
        return Promise.resolve(m === 'pluginPanels' ? window.__pp.answer : null);
      },
    };
    window.__pp = { calls, shell, answer: a };
    const m = await import('/js/plugin-panels.js');
    window.__pp.api = m.installPluginPanels({ rig: { shell: 'native', platform }, shell,
      sidebar: () => window.__rig.views.v6?.sidebar || null });
    return !!window.__pp.api;
  }, { a: answer, platform });
  const calls = (m) => ev((n) => window.__pp.calls.filter(([k]) => k === n).map(([, b]) => b), m);
  const clearCalls = () => ev(() => { window.__pp.calls.length = 0; });
  const pushTabs = (list) => ev((l) => window.__pp.shell.pluginPanels(l), list);
  const pushPanel = (id, msg) => ev(({ id, msg }) => window.__pp.shell.pluginPanel(id, msg), { id, msg });
  const tabIds = () => ev(() => [...document.querySelectorAll('[data-testid^="v6-sb-tab-"]')].map((b) => b.dataset.id));
  const openTab = async (id) => {
    await ev(() => {
      const sb = window.__rig.views.v6.sidebar;
      if (document.querySelector('.v6-side.rail')) sb.open(undefined, true);
    });
    await page.click(tid(`v6-sb-tab-${id}`));
    await until((m) => document.querySelector('[data-testid="v6-sb-body"]')?.dataset.module === m, id);
  };
  const prefs = () => ev(() => JSON.parse(localStorage.getItem('worship-rig.v6.sidebar') || 'null'));
  /** Install with the sample panel and open its tab. */
  const ready = async () => {
    await toPerform();
    assert.equal(await install({ panels: [TAB], items: { [ID]: ITEMS } }), true);
    await until((s) => document.querySelector(s), tid(`v6-sb-tab-${MOD}`));
    await openTab(MOD);
    await until((s) => document.querySelector(s), tid('v6-plp-i-fade'));
    await clearCalls();
  };
  const lastInput = async () => (await calls('pluginPanelInput')).at(-1);
  const attr = (id, a) => ev(({ s, a }) => document.querySelector(s).getAttribute(a), { s: tid(id), a });

  try {
    await T('PANELS: SURROUND (D75): a surround item is Rig’s own switch: the choice goes to Rig, never to the plugin; held under '
      + 'Lock; nothing where the engine has none', async () => {
      await toPerform();
      await ev(() => {
        const c = window.__rig.controller;
        window.__sr = { state: { available: true, choice: 'off', mode: 'off', mono: false }, set: [],
          was: [c.surroundState, c.setSurround] };
        c.surroundState = () => window.__sr.state;
        c.setSurround = (m) => {
          window.__sr.set.push(m);
          window.__sr.state = { ...window.__sr.state, choice: m, mode: m };
          c.dispatchEvent(new CustomEvent('surround', { detail: window.__sr.state }));
          return true;
        };
      });
      const item = { type: 'surround' };
      assert.equal(await install({ panels: [TAB], items: { [ID]: [item, { type: 'button', id: 'go', label: 'Go' }] } }), true);
      await until((s) => document.querySelector(s), tid(`v6-sb-tab-${MOD}`));
      await openTab(MOD);
      const seg = (v) => `${tid('v6-plp-surround')} button[data-value="${v}"]`;
      await until((s) => document.querySelector(s), seg('headphones'));
      await clearCalls();
      for (const v of ['off', 'headphones', 'speakers']) {
        const b = await page.locator(seg(v)).boundingBox();
        assert.ok(b.height >= 44 && b.width >= 44, `${v}: ${b.width} x ${b.height}`);
      }
      await page.click(seg('headphones'));
      assert.deepEqual(await ev(() => window.__sr.set), ['headphones']);
      assert.equal(await page.textContent(`${tid('v6-plp-surround')} [data-testid="surround-line"]`),
        'Sounds all around you');
      assert.equal((await calls('pluginPanelInput')).length, 0, 'the plugin gets no input from it');
      await page.screenshot({ path: path.join(shots, 'panels-surround.png') });
      await ev(() => window.__rig.store.set('settings.performLock', true));
      await page.click(seg('speakers'));
      assert.deepEqual(await ev(() => window.__sr.set), ['headphones'], 'a tap under Lock');
      await hold(seg('speakers'));
      assert.deepEqual(await ev(() => window.__sr.set), ['headphones', 'speakers'], 'a hold');
      await ev(() => {
        const c = window.__rig.controller;
        window.__rig.store.set('settings.performLock', false);
        [c.surroundState, c.setSurround] = window.__sr.was; // the controller's own, over an engine that says it can
        Object.assign(window.__rig.engine, { surroundAvailable: true, outputsAvailable: true, setSurround() {},
          outputPairs: () => ({ channels: 2, pairs: 1, deviceId: 'phones' }) });
        window.__rig.store.set('settings.monoOutput', true);
      });
      const lineIs = (t) => until(([s, x]) => document.querySelector(`${s} [data-testid="surround-line"]`).textContent === x,
        [tid('v6-plp-surround'), t]);
      await lineIs('Mono output is on. Headphones or Speakers turns it off.');
      await page.click(seg('headphones'));
      await lineIs('Sounds all around you');
      assert.equal(await ev(() => window.__rig.store.get().settings.monoOutput), false);
      await page.locator('.toast', { hasText: 'Mono output is off now.' }).waitFor({ state: 'visible' });
      await page.waitForTimeout(400); // it and the button's colour come in
      await page.screenshot({ path: path.join(shots, 'panels-surround-mono-off.png') });
      await ev(() => { // the Chrome page's own: none
        const { engine, store, controller } = window.__rig;
        store.set('settings.surround', null);
        for (const k of ['surroundAvailable', 'outputsAvailable', 'setSurround', 'outputPairs']) delete engine[k];
        controller.dispatchEvent(new CustomEvent('surround'));
      });
      assert.equal(await page.isVisible(tid('surround')), false);
      await pushTabs([]);
    });

    await T('PANELS: a plugin tab joins the sidebar at the end, shown; the header names the plugin; panel.shown',
      async () => {
      await toPerform();
      const before = await tabIds();
      assert.ok(!before.includes(MOD));
      assert.equal(await install({ panels: [TAB], items: { [ID]: ITEMS } }), true);
      await until((s) => document.querySelector(s), tid(`v6-sb-tab-${MOD}`));
      assert.deepEqual(await tabIds(), [...before, MOD], 'the new tab goes last');
      assert.equal(await ev((s) => document.querySelector(s).textContent.trim(), tid(`v6-sb-tab-${MOD}`)), 'Hello');
      // the customize list names it as a plugin's
      await page.click(tid('v6-sb-customize'));
      await until((s) => document.querySelector(s), tid(`v6-cz-${MOD}`));
      assert.match(await ev((s) => document.querySelector(s).textContent, tid(`v6-cz-${MOD}`)), /Hello/);
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('[data-testid="v6-sb-cz"]'));
      await openTab(MOD);
      await until((s) => document.querySelector(s), tid('v6-plp-i-fade'));
      assert.equal(await ev((s) => document.querySelector(s).textContent, tid('v6-plp-head')), 'Hello Panel · plugin');
      assert.deepEqual((await calls('pluginPanelShown')).at(-1), { id: ID, shown: true });
      await openTab(before[0]);
      assert.deepEqual((await calls('pluginPanelShown')).at(-1), { id: ID, shown: false });
      assert.equal(await ev((s) => !!document.querySelector(s), tid('v6-plp-panel')), false,
        'only the open tab mounts');
    });

    await T('PANELS: every item type draws as plain text with 44 px targets (≤ 5 options segmented, more a list)',
      async () => {
      await ready();
      const got = await ev(() => {
        const q = (s) => document.querySelector(`[data-testid="v6-plp-${s}"]`);
        return {
          status: [q('i-st').textContent, q('i-st').getAttribute('role'), q('i-st').getAttribute('aria-live')],
          note: [q('i-note').textContent, q('i-note').querySelector('b') === null],
          seg: q('c-mood').querySelectorAll('button.seg').length,
          segOn: q('i-mood-rain').getAttribute('aria-checked'),
          list: q('i-key').tagName, listValue: q('i-key').value,
          // REAL22: WebKit's own menu button is 22 px high whatever min-height says; ours isn't
          listLook: getComputedStyle(q('i-key')).appearance,
          toggle: q('i-birds').getAttribute('aria-pressed'),
          slider: q('i-level').querySelector('input[type=range]') !== null,
          sliderText: q('i-level').querySelector('output').textContent,
          primary: q('i-next').classList.contains('primary'),
          heading: [...document.querySelectorAll('.v6-plp-head')].map((e) => e.textContent),
        };
      });
      assert.deepEqual(got, {
        status: ['Playing: Rain', 'status', 'polite'], note: ['<b>Plain</b> text only', true], seg: 3, segOn: 'true',
        list: 'SELECT', listValue: '2', listLook: 'none', toggle: 'true',
        slider: true, sliderText: '50 %', primary: true,
        heading: ['Mood'],
      });
      const small = await ev(() => [...document.querySelectorAll('.v6-plp button, .v6-plp select, .v6-plp input')]
        .filter((b) => b.getClientRects().length)
        .map((b) => [b.dataset.testid || b.className, b.getBoundingClientRect()])
        .filter(([, r]) => r.width < 43.5 || r.height < 43.5).map(([n, r]) => `${n} ${r.width}x${r.height}`));
      assert.deepEqual(small, []);
      // nothing sticks out of the 280 px sidebar
      const out = await ev(() => {
        const side = document.querySelector('[data-testid="v6-right"]').getBoundingClientRect();
        return [...document.querySelectorAll('.v6-plp *')].filter((e) => e.getClientRects().length)
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.left < side.left - 0.5 || r.right > side.right + 0.5;
          }).map((e) => e.dataset.testid || e.className);
      });
      assert.deepEqual(out, []);
    });

    await T('PANELS: five segments show their whole words; a long panel scrolls and squeezes nothing (REAL22)',
      async () => {
      await ready();
      // a real plugin's shape: a segment longer than the rest, more items than the sidebar has room for
      const moods = ['Low', 'Evening', 'Warm', 'Quiet', 'Slow'].map((label, i) => ({ value: `m${i}`, label }));
      await pushPanel(ID, { op: 'set', items: [
        { type: 'status', id: 'st', text: 'Playing: Low, C major, 72 bpm' },
        { type: 'choice', id: 'mood', label: 'Mood', value: 'm0', options: moods },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ type: 'toggle', id: `t${n}`, label: `Switch ${n}`, value: false })),
      ] });
      await until((s) => document.querySelector(s), tid('v6-plp-i-t8'));
      const r = await ev(() => {
        const list = document.querySelector('[data-testid="v6-plp-items"]');
        const segs = [...list.querySelectorAll('button.seg')];
        return { segs: segs.length, rows: new Set(segs.map((b) => Math.round(b.getBoundingClientRect().top))).size,
          // the words against the button's inside (its padding kept)
          cut: segs.filter((b) => {
            const range = document.createRange();
            range.selectNodeContents(b);
            const t = range.getBoundingClientRect();
            const box = b.getBoundingClientRect();
            return t.left < box.left + 2 || t.right > box.right - 2;
          }).map((b) => b.textContent),
          scrolls: list.scrollHeight > list.clientHeight || list.parentElement.scrollHeight > list.clientHeight,
          squeezed: [...list.children].filter((e) => e.scrollHeight > e.clientHeight + 1)
            .map((e) => `${e.dataset.testid || e.className} ${e.scrollHeight} in ${e.clientHeight}`) };
      });
      assert.deepEqual(r, { segs: 5, rows: 1, cut: [], scrolls: true, squeezed: [] });
    });

    await T('PANELS: input from a button, a toggle, segmented, a list, a row; drawn at once; focus and Space stay',
      async () => {
      await ready();
      await page.click(tid('v6-plp-i-fade'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'fade' });
      await page.click(tid('v6-plp-i-next'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'next' });
      await page.click(tid('v6-plp-i-birds'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'birds', value: false });
      assert.equal(await attr('v6-plp-i-birds', 'aria-pressed'), 'false');
      await page.click(tid('v6-plp-i-mood-night'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'mood', value: 'night' });
      await page.selectOption(tid('v6-plp-i-key'), '5');
      assert.deepEqual(await lastInput(), { id: ID, item: 'key', value: 5 }, 'a number option stays a number');
      await page.waitForTimeout(50);
      const focus = await ev(() => !!document.activeElement?.closest('.v6-plp'));
      assert.equal(focus, false, 'no control in the panel keeps the focus (Space stays the pedal)');
      const n = (await calls('pluginPanelInput')).length;
      await page.click(tid('v6-plp-i-fade'));
      await page.keyboard.press('Space');
      await page.keyboard.press('Space');
      await page.waitForTimeout(150);
      assert.equal((await calls('pluginPanelInput')).length, n + 1, 'Space sent nothing');
      // the page kept what it drew (PANEL.md: optimistic) until the plugin says otherwise
      const items = await ev(() => window.__pp.api.entries()[0].items);
      const flat = items.flatMap((i) => [i, ...(i.items || [])]);
      assert.equal(flat.find((i) => i.id === 'birds').value, false);
      assert.equal(flat.find((i) => i.id === 'key').value, 5);
    });

    await T('PANELS: a slider sends ≤ 20 inputs a second while it moves, and the value it ends on', async () => {
      await ready();
      await page.locator(tid('v6-plp-i-level')).scrollIntoViewIfNeeded(); // the panel is taller than the sidebar
      const box = await page.locator(`${tid('v6-plp-i-level')} input`).boundingBox();
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      const t0 = Date.now();
      for (let i = 1; i <= 50; i++) {
        await page.mouse.move(box.x + box.width / 2 - i * 2, y);
        await page.waitForTimeout(16);
      }
      const ms = Date.now() - t0;
      await page.mouse.up();
      await page.waitForTimeout(200);
      const sent = (await calls('pluginPanelInput')).filter((b) => b.item === 'level');
      assert.ok(sent.length >= 3, `it sent while moving (${sent.length})`);
      assert.ok(sent.length <= Math.ceil((ms / 1000) * 20) + 2, `${sent.length} inputs in ${ms} ms`);
      const shown = await ev(() => window.__pp.api.entries()[0].items.find((i) => i.id === 'level').value);
      assert.ok(shown < 0.5);
      assert.equal(sent.at(-1).value, shown, 'the last value went');
      assert.deepEqual(sent.map((b) => b.value).filter((v) => v !== Number(v.toFixed(2))), [], 'whole steps (REAL22)');
      assert.equal(await ev(() => !!document.activeElement?.closest('.v6-plp')), false);
    });

    await T('PANELS: panel.update changes one control in place; a set the page refuses changes nothing', async () => {
      await ready();
      await ev(() => { document.querySelector('[data-testid="v6-plp-i-birds"]').__mark = 1; });
      await pushPanel(ID, { op: 'update', item: { type: 'toggle', id: 'birds', label: 'Birds on', value: false } });
      await pushPanel(ID, { op: 'update', item: { type: 'status', id: 'st', text: 'Playing: Night' } });
      await pushPanel(ID, { op: 'update', item: { type: 'slider', id: 'level', label: 'Level', min: 0, max: 1,
        step: 0.01, value: 0.8, valueText: '80 %' } });
      const got = await ev(() => {
        const q = (s) => document.querySelector(`[data-testid="v6-plp-${s}"]`);
        return [q('i-birds').__mark, q('i-birds').textContent, q('i-birds').getAttribute('aria-pressed'),
          q('i-st').textContent, q('i-level').querySelector('output').textContent];
      });
      assert.deepEqual(got, [1, 'Birds on', 'false', 'Playing: Night', '80 %']);
      // an update that changes the type, an unknown id: dropped
      await pushPanel(ID, { op: 'update', item: { type: 'button', id: 'birds', label: 'X' } });
      await pushPanel(ID, { op: 'update', item: { type: 'button', id: 'nope', label: 'X' } });
      assert.equal(await ev((s) => document.querySelector(s).textContent, tid('v6-plp-i-birds')), 'Birds on');
      // a set with an item type the page doesn't know, or markup in an id: refused here too
      await pushPanel(ID, { op: 'set', items: [{ type: 'iframe', id: 'x', text: 'x' }] });
      await pushPanel(ID, { op: 'set', items: [{ type: 'button', id: '<img>', label: 'x' }] });
      assert.equal(await ev((s) => !!document.querySelector(s), tid('v6-plp-i-fade')), true);
      assert.equal(await ev(() => !!document.querySelector('.v6-plp iframe, .v6-plp img')), false);
      // a new set replaces the panel; long text is cut with …
      await pushPanel(ID, { op: 'set', items: [{ type: 'text', id: 'long', text: 'x'.repeat(260) }] });
      await until((s) => document.querySelector(s), tid('v6-plp-i-long'));
      const t = await ev((s) => document.querySelector(s).textContent, tid('v6-plp-i-long'));
      assert.equal([...t].length, 200);
      assert.ok(t.endsWith('…'));
      assert.equal(await ev((s) => !!document.querySelector(s), tid('v6-plp-i-fade')), false);
    });

    await T('PANELS: Perform Lock — a tap does nothing, a hold does; the slider and the long list are frozen',
      async () => {
      await ready();
      await ev(() => window.__rig.store.set('settings.performLock', true));
      await until(() => document.querySelector('.v6-plp.locked'));
      assert.equal(await ev((s) => getComputedStyle(document.querySelector(s)).display, tid('v6-plp-lockline')),
        'flex');
      await page.click(tid('v6-plp-i-fade'));
      await page.click(tid('v6-plp-i-birds'));
      await page.click(tid('v6-plp-i-mood-sea'));
      await page.waitForTimeout(100);
      assert.deepEqual(await calls('pluginPanelInput'), [], 'taps under Lock send nothing');
      assert.equal(await ev((s) => document.querySelector(s).getAttribute('aria-checked'), tid('v6-plp-i-mood-sea')),
        'false', 'a tapped segment goes back');
      assert.equal(await attr('v6-plp-i-birds', 'aria-pressed'), 'true');
      assert.equal(await ev((s) => document.querySelector(s).classList.contains('hint'), tid('v6-plp-lockline')), true);
      await hold(tid('v6-plp-i-fade'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'fade' });
      await hold(tid('v6-plp-i-birds'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'birds', value: false });
      await hold(tid('v6-plp-i-mood-sea'));
      assert.deepEqual(await lastInput(), { id: ID, item: 'mood', value: 'sea' });
      assert.equal(await ev((s) => document.querySelector(s).getAttribute('aria-checked'), tid('v6-plp-i-mood-sea')),
        'true');
      await page.waitForTimeout(800);
      const n = (await calls('pluginPanelInput')).length;
      assert.equal(n, 3, 'each hold sent once (the click after the hold is not a second press)');
      assert.deepEqual(await ev(() => [document.querySelector('[data-testid="v6-plp-i-level"] input').disabled,
        document.querySelector('[data-testid="v6-plp-i-key"]').disabled]), [true, true]);
      await ev(() => window.__rig.store.set('settings.performLock', false));
      await until(() => !document.querySelector('.v6-plp.locked'));
      assert.deepEqual(await ev(() => [document.querySelector('[data-testid="v6-plp-i-level"] input').disabled,
        document.querySelector('[data-testid="v6-plp-i-key"]').disabled]), [false, false]);
    });

    await T('WINDOW: Open window in the tab\'s header — only a running plugin with a window; a hold under Lock',
      async () => {
      await ready();
      const btn = tid('v6-plp-window');
      const shown = () => ev((s) => document.querySelector(s).getClientRects().length > 0, btn);
      assert.equal(await shown(), false, 'no window: no button');
      await pushTabs([{ ...TAB, window: 'Lights' }]);
      await until((s) => document.querySelector(s).getClientRects().length > 0, btn);
      const box = await ev((s) => {
        const b = document.querySelector(s);
        const r = b.getBoundingClientRect();
        const n = document.querySelector('[data-testid="v6-plp-head"]').getBoundingClientRect();
        const p = b.closest('.v6-plp').getBoundingClientRect();
        return { text: b.textContent, h: r.height, w: r.width, inside: r.right <= p.right + 0.5, beside: n.right <= r.left,
          cut: b.scrollWidth > b.clientWidth, name: n.width };
      }, btn);
      assert.equal(box.text, 'Open window');
      assert.ok(box.h >= 44 && box.w >= 44, `44 px (${box.w} x ${box.h})`);
      assert.ok(box.inside && box.beside && !box.cut && box.name > 60, JSON.stringify(box));
      await x.page.screenshot({ path: path.join(shots, 'panels-open-window.png') });
      await clearCalls();
      await page.click(btn);
      assert.deepEqual(await calls('pluginWindowOpen'), [{ id: ID }]);
      assert.equal(await ev(() => !!document.activeElement?.closest('.v6-plp')), false, 'no focus left on it');
      await ev(() => window.__rig.store.set('settings.performLock', true));
      await until(() => document.querySelector('.v6-plp.locked'));
      await page.click(btn);
      await page.waitForTimeout(100);
      assert.equal((await calls('pluginWindowOpen')).length, 1, 'a tap under Lock does nothing');
      await hold(btn);
      await until(() => window.__pp.calls.filter(([m]) => m === 'pluginWindowOpen').length === 2);
      await page.waitForTimeout(300);
      assert.equal((await calls('pluginWindowOpen')).length, 2, 'one hold, one open');
      await ev(() => window.__rig.store.set('settings.performLock', false));
      await until(() => !document.querySelector('.v6-plp.locked'));
      await pushTabs([{ ...TAB, window: 'Lights', state: 'stopped', canStart: true }]);
      await until((s) => document.querySelector(s).getClientRects().length === 0, btn);
      await pushTabs([TAB]);
    });

    await T('PANELS: a stopped plugin — "isn’t running", Start, or why; a new run starts empty', async () => {
      await ready();
      await pushTabs([{ ...TAB, state: 'stopped', canStart: true }]);
      await until((s) => document.querySelector(s), tid('v6-plp-off'));
      assert.match(await ev((s) => document.querySelector(s).textContent, tid('v6-plp-off')),
        /Hello Panel isn’t running/);
      await page.click(tid('v6-plp-start'));
      assert.deepEqual(await calls('pluginPanelStart'), [{ id: ID }]);
      // locked: Start needs the hold too
      await ev(() => window.__rig.store.set('settings.performLock', true));
      await until(() => document.querySelector('.v6-plp.locked'));
      await page.click(tid('v6-plp-start'));
      await page.waitForTimeout(100);
      assert.equal((await calls('pluginPanelStart')).length, 1);
      await hold(tid('v6-plp-start'));
      assert.equal((await calls('pluginPanelStart')).length, 2);
      await ev(() => window.__rig.store.set('settings.performLock', false));
      const why = 'Needs approval in Settings › Plugins';
      await pushTabs([{ ...TAB, state: 'stopped', canStart: false, why }]);
      await until((w) => document.querySelector('[data-testid="v6-plp-off"]')?.textContent.includes(w), why);
      assert.equal(await ev((s) => !!document.querySelector(s), tid('v6-plp-start')), false);
      await pushTabs([{ ...TAB, state: 'starting' }]);
      await until(() => /is starting…/.test(document.querySelector('[data-testid="v6-plp-off"]')?.textContent || ''));
      await pushTabs([TAB]);
      await until((s) => document.querySelector(s), tid('v6-plp-wait'));
      assert.equal(await ev(() => window.__pp.api.entries()[0].items), null, 'the old run’s panel is gone');
      await pushPanel(ID, { op: 'set', items: [{ type: 'button', id: 'again', label: 'Again' }] });
      await until((s) => document.querySelector(s), tid('v6-plp-i-again'));
    });

    await T('PANELS: a removed tab keeps its place and its hidden choice for a reinstall', async () => {
      await ready();
      await pushTabs([]);
      await until((m) => !document.querySelector(`[data-testid="v6-sb-tab-${m}"]`), MOD);
      assert.equal(await ev((s) => !!document.querySelector(s), tid('v6-plp-panel')), false);
      assert.ok((await prefs()).order.includes(MOD), 'its place stays in the layout');
      assert.deepEqual((await calls('pluginPanelShown')).at(-1), { id: ID, shown: false });
      await pushTabs([TAB]);
      await until((s) => document.querySelector(s), tid(`v6-sb-tab-${MOD}`));
      // hidden in the customize list, then removed and back: still hidden
      await page.click(tid('v6-sb-customize'));
      await page.click(tid(`v6-cz-show-${MOD}`));
      await page.keyboard.press('Escape');
      await until((m) => !document.querySelector(`[data-testid="v6-sb-tab-${m}"]`), MOD);
      assert.ok((await prefs()).hidden.includes(MOD));
      await pushTabs([]);
      await pushTabs([TAB]);
      await page.waitForTimeout(200);
      assert.equal(await ev((s) => !!document.querySelector(s), tid(`v6-sb-tab-${MOD}`)), false);
      assert.ok((await prefs()).hidden.includes(MOD));
      // shown again
      await page.click(tid('v6-sb-customize'));
      await page.click(tid(`v6-cz-show-${MOD}`));
      await page.keyboard.press('Escape');
      await until((s) => document.querySelector(s), tid(`v6-sb-tab-${MOD}`));
      // a new title moves nothing
      const order = await tabIds();
      await pushTabs([{ ...TAB, title: 'Hi there' }]);
      await until((s) => document.querySelector(s)?.textContent.trim() === 'Hi there', tid(`v6-sb-tab-${MOD}`));
      assert.deepEqual(await tabIds(), order);
    });

    await T('PANELS: 9 tabs (4 plugins) at the 280 px default wrap inside the sidebar, 44 px each; the rail lists them',
      async () => {
      await toPerform();
      await ev(() => localStorage.removeItem('worship-rig.v6.sidebar'));
      await ev(() => { window.__rig.unmountViews(); window.__rig.mountViews(); });
      await until(() => window.__rig.views.v6?.sidebar);
      const base = (await tabIds()).length;
      const extra = ['a', 'b', 'c', 'd'].map((k, i) => ({ ...TAB, id: `com.example.p${k}`,
        title: ['Ambient', 'SetFlow', 'Planning', 'ProPresenter'][i], name: `Plugin ${k}` }));
      assert.equal(await install({ panels: extra, items: {} }), true);
      await until((n) => document.querySelectorAll('[data-testid^="v6-sb-tab-"]').length === n, base + extra.length);
      for (const w of [1280, 1440]) {
        await page.setViewportSize({ width: w, height: 800 });
        await page.waitForTimeout(250);
        const r = await ev(() => {
          const side = document.querySelector('[data-testid="v6-right"]').getBoundingClientRect();
          const head = document.querySelector('.v6-sb-h');
          return {
            width: Math.round(side.width), many: head.hasAttribute('data-many'),
            bad: [...document.querySelectorAll('[data-testid^="v6-sb-tab-"]')].map((b) => [b.dataset.id,
              b.getBoundingClientRect()]).filter(([, t]) => t.left < side.left - 0.5 || t.right > side.right + 0.5
              || t.width < 43.5 || t.height < 43.5)
              .map(([id, t]) => `${id} ${t.left}-${t.right} ${t.width}x${t.height}`),
            // REAL22: every title whole (the longest a plugin may have is 12 letters)
            cut: [...document.querySelectorAll('[data-testid^="v6-sb-tab-"] span')]
              .filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
          };
        });
        assert.equal(r.width, 280, `the default width at ${w}`);
        assert.equal(r.many, true);
        assert.deepEqual(r.bad, [], `at ${w}`);
        assert.deepEqual(r.cut, [], `at ${w}`);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.click(tid('v6-sb-collapse'));
      await until(() => document.querySelector('.v6-side.rail'));
      for (const e of extra) {
        assert.equal(await ev((s) => !!document.querySelector(s), tid(`v6-rb-plugin:${e.id}`)), true);
      }
      await page.click(tid(`v6-rb-plugin:${extra[0].id}`));
      await until((s) => document.querySelector(s), tid('v6-plp-wait'));
    });

    await T('PANELS: a remount of the views gets the tabs back (attach)', async () => {
      await ready();
      await ev(() => window.__rig.unmountViews());
      await ev(() => window.__rig.mountViews());
      await until(() => window.__rig.views.v6?.sidebar);
      await ev(() => window.__pp.api.attach());
      await until((s) => document.querySelector(s), tid(`v6-sb-tab-${MOD}`));
      await openTab(MOD);
      await until((s) => document.querySelector(s), tid('v6-plp-i-fade'));
    });

    await T('PANELS: not installed outside the Mac app (iPad, no shell)', async () => {
      assert.equal(await install({ panels: [TAB], items: {} }, 'ios'), false);
      assert.equal(await ev(() => window.__pp.calls.length), 0);
    });

    await T('PANELS: screenshots 1440×900 Daylight Day + Sanctuary', async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      try {
        await ev(() => localStorage.removeItem('worship-rig.v6.sidebar'));
        await ev(() => { window.__rig.unmountViews(); window.__rig.mountViews(); });
        await until(() => window.__rig.views.v6?.sidebar);
        await ready();
        for (const theme of ['daylight-day', 'sanctuary']) {
          assert.equal(await ev(async (t) => {
            window.__rig.store.set('settings.theme', t);
            await window.__rig.theme.pending;
            return window.__rig.theme.current;
          }, theme), theme);
          await page.waitForTimeout(500);
          await ev(() => {
            document.activeElement?.blur?.();
            // the first-run card and the browser's MIDI toast aren't part of the panel (hidden for the picture only)
            for (const e of document.querySelectorAll('[data-testid="start-card"], .toast')) e.style.display = 'none';
          });
          await page.screenshot({ path: path.join(shots, `panels-sidebar-${theme}.png`) });
          await page.locator(tid('v6-right')).screenshot({ path: path.join(shots, `panels-panel-${theme}.png`) });
        }
      } finally {
        await ev(() => {
          for (const e of document.querySelectorAll('[data-testid="start-card"], .toast')) e.style.display = '';
        });
        await page.setViewportSize({ width: 1280, height: 800 });
      }
    });
  } finally {
    await ev(() => {
      window.__pp?.api?.destroy();
      delete window.__pp;
      if (window.__rig.store.get().settings.performLock) window.__rig.store.set('settings.performLock', false);
      const { store } = window.__rig;
      if (store.get().settings.theme !== 'sanctuary') store.set('settings.theme', 'sanctuary');
      localStorage.removeItem('worship-rig.v6.sidebar');
    }).catch(() => {});
    await ev(() => { window.__rig.unmountViews(); window.__rig.mountViews(); }).catch(() => {});
    await until(() => window.__rig.views.v6?.sidebar).catch(() => {});
  }
}
