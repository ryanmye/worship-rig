// Settings suite, "v6" mode (UI v6 U6; native DECISIONS D21; mockup native/docs/design/mockups/settings.html): the v6
// Settings (views/v6/settings.js) applied to the Settings DOM, in the real app. Since D64 (2.0.2) there is no classic
// Settings: the v6 Settings always applies.
//   - the control-count proof: the plain Settings DOM (the v6 module stubbed out for one boot) renders controls that are
//     each the same element once the v6 Settings applies, in a category with a visible tab, hidden exactly when the
//     plain DOM hides them (and the same by signature on a normal boot);
//   - category summaries (live), search (filter, Enter, Esc), deep links, MIDI Learn and Perform layout categories,
//     theme cards apply themes, the narrow (iPad portrait) drill-in, a Mac-app run (the fixture with a fake rig);
//   - screenshots → $U6_SHOTS (default test/phase2/settings/screenshots/v6/): every category at 1280×800 Sanctuary,
//     820×1180 list + detail, Sanctuary Day.
// Called by run.mjs; results go into its table.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { touch2SettingsTests } from './touch2.mjs';
import { touch3SettingsTests } from './touch3.mjs';

/** Every control in the Settings dialog, tagged once (expando) so the same element can be found again. */
function inventory(tag) {
  const dlg = document.querySelector('#view-settings .st-dialog');
  const SEL = 'button, select, input, textarea, summary, a[href], [role=radio], [role=switch], [role=tab]';
  window.__u6n ||= 0;
  return [...dlg.querySelectorAll(SEL)].filter((e) => !e.closest('.v6-st-search, .v6-st-back')).map((e) => {
    if (tag && !e.__u6) e.__u6 = ++window.__u6n;
    const panel = e.closest('.st-panel');
    let hidden = false;
    for (let x = e; x && x !== panel && x !== dlg; x = x.parentElement) if (x.hidden) hidden = true;
    const sig = e.dataset.testid || e.dataset.bind || e.getAttribute('aria-label') || e.dataset.cat
      || e.dataset.themeId || e.dataset.control || `${e.tagName}:${(e.textContent || '').trim().slice(0, 30)}`;
    return { id: e.__u6 || 0, sig: `${e.tagName.toLowerCase()}|${sig}`, cat: panel ? panel.dataset.cat : '(nav)',
      hidden };
  });
}

/**
 * @param {{browser: import('playwright').Browser, createServer: Function, ROOT: string, SHOTS: string,
 *   results: object[]}} o
 */
export async function runV6({ browser, createServer, ROOT, SHOTS, results }) {
  const mode = 'v6';
  const OUT = process.env.U6_SHOTS || path.join(SHOTS, 'v6');
  fs.mkdirSync(OUT, { recursive: true });
  const userSamplesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-settings-v6-'));
  const server = createServer({ appDir: path.join(ROOT, 'app'), port: 0, userSamples: [userSamplesDir] });
  const info = await server.listen();
  const origin = `http://127.0.0.1:${info.port}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await pinTheme(context, 'sanctuary');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
  // store.js with its listener Set exposed (the ui-v6 suite's probe)
  await context.route('**/js/store.js', async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace('const listeners = new Set();',
      'const listeners = new Set(); globalThis.__storeListeners = listeners;');
    await route.fulfill({ response: res, body });
  });
  const page = await context.newPage();
  const errors = [];
  const reqs = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => reqs.push(new URL(r.url()).pathname));
  const T = async (name, fn) => {
    if (process.env.RIG_ONLY && !new RegExp(process.env.RIG_ONLY).test(name)) return;
    const t0 = Date.now();
    try {
      await fn();
      results.push({ mode, name, ok: true });
      console.log(`  ✓ [${mode}] ${name} (${Date.now() - t0} ms)`);
    } catch (err) {
      results.push({ mode, name, ok: false, err });
      console.log(`  ✗ [${mode}] ${name}\n      ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 6)
        .join('\n      ')}`);
      try {
        await page.evaluate(() => {
          window.__rig.views.settings.v6?.search('');
          if (window.__rig.views.settings.isOpen) window.__rig.ctx.closeSettings();
        });
      } catch { /* the next test reports its own failure */ }
    }
  };
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const until = (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  const open = async (section) => {
    await ev((s) => window.__rig.ctx.openSettings(s ? { section: s } : {}), section || null);
    await until(() => window.__rig.views.settings.isOpen);
  };
  const close = async () => {
    await ev(() => window.__rig.ctx.closeSettings());
    await until(() => document.getElementById('view-settings').hidden);
  };
  const cat = async (id) => {
    await page.click(`#view-settings [role=tab][data-cat="${id}"]`);
    await until((c) => !document.querySelector(`#view-settings [role=tabpanel][data-cat="${c}"]`).hidden, id);
  };
  // D64: no classic Settings to compare with. For the control-count proof one boot gets a stub in place of
  // views/v6/settings.js (enhanceSettings keeps its api and returns null), so the plain Settings DOM can be counted;
  // the real module (a second copy, ?real) is then applied to that very DOM.
  const V6_ROUTE = '**/js/views/v6/settings.js';
  const V6_STUB = 'export async function loadSettingsCss() {}\nexport function unloadSettingsCss() {}\n'
    + 'export function enhanceSettings(api) { globalThis.__v6SettingsApi = api; return null; }\n';
  const stubV6 = () => page.route(V6_ROUTE, (route) => route.fulfill({ contentType: 'text/javascript', body: V6_STUB }));
  const applyRealV6 = () => ev(async () => {
    const m = await import('/js/views/v6/settings.js?real');
    await m.loadSettingsCss();
    window.__realV6 = m.enhanceSettings(window.__v6SettingsApi);
    return !!window.__realV6;
  });
  /** Let Settings' async renders land (My Samples' /api/health → Rescan, the About rows) before comparing. */
  const settle = async () => {
    await until(() => !!document.querySelector('.st-samples-rescan'), null, 8000).catch(() => {});
    await until(() => document.querySelectorAll('#view-settings .st-about dt').length > 0, null, 8000).catch(() => {});
    await page.waitForTimeout(300);
  };
  const tabCats = () => ev(() => [...document.querySelectorAll('#view-settings [role=tab]')].map((t) => t.dataset.cat));
  const sum = (id) => page.textContent(`[data-testid="settings-sum-${id}"]`);
  const clean = () => ev(() => {
    for (const t of document.querySelectorAll('#toasts > *')) t.remove();
    for (const c of document.querySelectorAll('.st-body')) c.scrollTop = 0;
    document.activeElement?.blur?.();
  });

  console.log(`\n[${mode}] ${origin} (the app; one boot with the v6 Settings stubbed, then normal boots)`);
  try {
    let today = null;
    await T('boot with the v6 Settings module stubbed: the plain Settings DOM, nothing of the v6 Settings drawn',
      async () => {
        await stubV6();
        await page.goto(`${origin}/`);
        await until(() => !!(window.__rig && window.__rig.views && window.__rig.views.settings), null, 30000);
        await waitRigReady(page, { timeout: 40000, what: `[${mode}] window.__rig.ready` });
        const ov = await page.$('#overlay-start:not([hidden])');
        if (ov) await ov.click();
        await page.waitForTimeout(800);
        await until(() => !!window.__v6SettingsApi);
        await open();
        assert.equal(await ev(() => window.__rig.views.settings.v6), null);
        assert.equal(await ev(() => document.querySelectorAll('.v6-st, link[data-v6-settings-css], .v6-st-sum').length),
          0);
        assert.deepEqual(await tabCats(),
          ['sound', 'keyboards', 'samples', 'look', 'library', 'about']);
        await cat('sound');
        await settle();
        today = await ev(inventory, true);
        await close();
      });

    await T('every control of the plain Settings DOM is still there once the v6 Settings applies (same element, '
      + 'reachable, same hidden state); deep categories in the v6 order', async () => {
      assert.ok(today, 'the stubbed boot ran');
      await open();
      await settle();
      assert.equal(await applyRealV6(), true, 'the v6 Settings applied');
      const now = await ev(inventory, false);
      const byId = new Map(now.filter((x) => x.id).map((x) => [x.id, x]));
      // Settings rebuilds a few controls on open / close (the pedal test, the pad and My Samples buttons): those
      // are matched by signature among the untagged ones; every other control must be the very same element
      const fresh = now.filter((x) => !x.id);
      const rebuilt = [];
      const missing = [];
      const pair = new Map();
      for (const x of today) {
        if (byId.has(x.id)) {
          pair.set(x, byId.get(x.id));
          continue;
        }
        const i = fresh.findIndex((y) => y.sig === x.sig);
        if (i < 0) missing.push(x.sig);
        else {
          rebuilt.push(x.sig);
          pair.set(x, fresh.splice(i, 1)[0]);
        }
      }
      assert.deepEqual(missing, [], 'every control of the plain DOM is in the v6 Settings');
      const changed = today.filter((x) => pair.get(x).hidden !== x.hidden);
      assert.deepEqual(changed.map((x) => x.sig), [], 'hidden exactly when the plain DOM hides it');
      // reachable: the control's category has a visible tab in the nav
      const unreachable = await ev((list) => list.filter((x) => {
        if (x.cat === '(nav)') return false;
        const t = document.querySelector(`#view-settings [role=tab][data-cat="${x.cat}"]`);
        return !t || t.hidden || getComputedStyle(t).display === 'none';
      }).map((x) => x.sig), now);
      assert.deepEqual(unreachable, []);
      const added = fresh;
      console.log(`    control count: plain ${today.length} (${today.length - rebuilt.length} the same element, `
        + `${rebuilt.length} rebuilt: ${rebuilt.join(', ')}); v6 ${now.length} = ${today.length} `
        + `+ ${added.length} new (${added.map((x) => x.sig.split('|')[1]).join(', ')})`);
      assert.equal(now.length, today.length + added.length);
      assert.deepEqual(await tabCats(),
        ['sound', 'keyboards', 'midilearn', 'samples', 'layout', 'look', 'library', 'about']);
      // learnSection moved into MIDI Learn; Perform view stays in Look (the preview switch where Ryan knows it)
      assert.equal(await ev(() => document.querySelector('[data-section="learn"]').closest('.st-panel').dataset.cat),
        'midilearn');
      assert.equal(await ev(() => document.querySelector('[data-section="perform"]').closest('.st-panel').dataset.cat),
        'look');
      await close();
      await page.unroute(V6_ROUTE);
    });

    await T('a normal boot: the same controls by signature (none missing)', async () => {
      await page.unroute(V6_ROUTE).catch(() => {});
      await page.goto(`${origin}/`);
      await until(() => !!window.__rig?.views?.settings?.v6, null, 30000);
      await waitRigReady(page, { timeout: 40000 });
      await open();
      // My Samples' Rescan and the About rows come after an async /api/health
      if (today.some((x) => /Rescan/.test(x.sig))) await until(() => !!document.querySelector('.st-samples-rescan'));
      await page.waitForTimeout(300);
      const now = await ev(inventory, false);
      const have = new Map();
      for (const x of now) have.set(x.sig, (have.get(x.sig) || 0) + 1);
      const miss = [];
      for (const x of today) {
        if (!have.get(x.sig)) miss.push(x.sig);
        else have.set(x.sig, have.get(x.sig) - 1);
      }
      assert.deepEqual(miss, []);
      await close();
    });

    await T('category summaries: each category’s state under its name, live', async () => {
      await open('sound');
      assert.match(await sum('sound'), /^System default · (\d+ ms|Lowest|Balanced|Safe)$/);
      assert.match(await sum('keyboards'), / · Normal touch$/);
      await ev(() => window.__rig.store.set('settings.velocitySens', 'hard'));
      await until(() => /Heavy touch$/.test(document.querySelector('[data-testid="settings-sum-keyboards"]')
        .textContent));
      await ev(() => window.__rig.store.set('settings.velocitySens', 'normal'));
      assert.equal(await sum('midilearn'), 'nothing learned yet');
      await ev(() => window.__rig.store.setMidiLearn('slots.0.gain', { cc: 20, channel: 0 }));
      await until(() => document.querySelector('[data-testid="settings-sum-midilearn"]').textContent
        === '1 control learned');
      assert.equal(await sum('layout'), 'sidebar open · snapshots shown');
      assert.equal(await sum('look'), 'Sanctuary · dark');
      assert.match(await sum('library'), /^\d+ songs · Export to back up$/);
      assert.equal(await sum('about'), 'Chrome');
      assert.equal(await sum('samples'), 'built-in sounds');
      await ev(() => window.__rig.store.set('settings.theme', 'daylight-day'));
      await until(() => document.querySelector('[data-testid="settings-sum-look"]').textContent
        === 'Daylight Day · Day');
      await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
      await until(() => document.querySelector('[data-testid="settings-sum-look"]').textContent === 'Sanctuary · dark');
      await close();
    });

    await T('MIDI Learn category: the learned list with Forget (= the row’s own Clear), the D20 rule, Learn… and '
      + 'today’s table', async () => {
      await open('midilearn');
      assert.equal(await ev(() => window.__rig.views.settings.category), 'midilearn');
      assert.match(await page.textContent('[data-testid="settings-learn-rule"]'), /Revert puts the song back/);
      const row = await page.textContent('[data-testid="settings-learned"] .v6-st-lrn');
      assert.match(row, /CC 20 · ch 1→Instrument 1 level/);
      assert.ok(await page.$('[data-testid="settings-panel-midilearn"] .st-learn-table tr[data-control="swell"]'));
      await page.click('[data-testid="settings-learned"] .v6-st-forget');
      await until(() => !window.__rig.store.get().settings.midiLearn['slots.0.gain']);
      await until(() => document.querySelector('[data-testid="settings-sum-midilearn"]').textContent
        === 'nothing learned yet');
      assert.match(await page.textContent('[data-testid="settings-learned"]'), /Nothing learned yet/);
      await page.click('[data-testid="settings-learn-new"]');
      assert.equal(await ev(() => document.activeElement?.classList.contains('st-learn')), true,
        'Learn… goes to the first Learn button');
      await close();
    });

    await T('Perform layout: the sidebar’s customize list reaches the live v6 sidebar (hide, order, Starts) and the '
      + 'snapshots row folds', async () => {
      await page.click('#view-switch button[data-value="perform"]').catch(() => {});
      await until(() => !!document.querySelector('.v6-side [data-testid="v6-sb-tab-notes"]'), null, 20000);
      await open('layout');
      assert.equal(await ev(() => window.__rig.views.settings.category), 'layout');
      await page.click('[data-testid="settings-sidebar-modules"] [data-testid="v6-cz-show-notes"]');
      await until(() => !document.querySelector('.v6-side [data-testid="v6-sb-tab-notes"]'));
      assert.deepEqual(await ev(() => JSON.parse(localStorage.getItem('worship-rig.v6.sidebar')).hidden), ['notes']);
      await page.click('[data-testid="settings-sidebar-modules"] [data-testid="v6-cz-show-notes"]');
      await until(() => !!document.querySelector('.v6-side [data-testid="v6-sb-tab-notes"]'));
      await page.click('[data-testid="settings-sidebar-modules"] [data-testid="v6-cz-up-setlist"]');
      await until(() => document.querySelector('.v6-side .v6-sb-tab')?.dataset.id === 'setlist');
      await page.click('[data-testid="settings-sidebar-modules"] [data-testid="v6-cz-up-drone"]');
      await until(() => document.querySelector('.v6-side .v6-sb-tab')?.dataset.id === 'drone');
      await page.click('[data-testid="settings-sidebar-modules"] [data-testid="v6-sb-starts-collapsed"]');
      await until(() => JSON.parse(localStorage.getItem('worship-rig.v6.sidebar')).starts === 'collapsed');
      await page.click('[data-testid="settings-sidebar-modules"] [data-testid="v6-sb-starts-open"]');
      await until(() => JSON.parse(localStorage.getItem('worship-rig.v6.sidebar')).starts === 'open');
      await page.click('[data-testid="setting-snapshots-row"] [data-value="folded"]');
      await until(() => document.querySelector('.v6-perform').classList.contains('snaps-folded'));
      await until(() => document.querySelector('[data-testid="settings-sum-layout"]').textContent
        === 'sidebar open · snapshots folded');
      assert.equal(await ev(() => localStorage.getItem('worship-rig.v6.snapshots')), 'folded');
      await page.click('[data-testid="setting-snapshots-row"] [data-value="shown"]');
      await until(() => !document.querySelector('.v6-perform').classList.contains('snaps-folded'));
      // the sidebar's own ⋯ shows what Settings changed (one storage, one set of rules)
      await close();
    });

    await T('C-SHIP (D33) Perform layout › Perform › Chord charts: today’s row, moved here; the search finds it by '
      + 'chart / chords / chordpro / lyrics; off → the Chart module leaves the sidebar, on → it comes back',
      async () => {
        await page.click('#view-switch button[data-value="perform"]').catch(() => {});
        await until(() => !!document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'), null, 20000);
        await open('layout');
        const row = '[data-testid="setting-row-chart-view"]';
        assert.deepEqual(await ev((r) => {
          const e = document.querySelector(r);
          return { cat: e.closest('.st-panel').dataset.cat, sec: e.closest('.st-section').dataset.section };
        }, row), { cat: 'layout', sec: 'perform-layout' });
        for (const q of ['chart', 'chords', 'chordpro', 'lyrics', 'chord charts']) {
          await page.fill('[data-testid="settings-search"]', q);
          await until(() => window.__rig.views.settings.v6.query !== '');
          assert.ok(await ev((r) => window.__rig.views.settings.v6.hits.some((x) => x.el.matches(r)), row),
            `“${q}” finds Chord charts`);
        }
        await page.fill('[data-testid="settings-search"]', '');
        await until(() => window.__rig.views.settings.v6.query === '');
        await page.click('[data-testid="setting-chart-view"]');
        await until(() => window.__rig.store.get().settings.chartView === false
          && !document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'));
        assert.equal(await ev(() => window.__rig.views.v6.sidebar.modules.includes('chart')), false);
        await page.click('[data-testid="setting-chart-view"]');
        await until(() => !('chartView' in window.__rig.store.get().settings)
          && !!document.querySelector('.v6-side [data-testid="v6-sb-tab-chart"]'));
        await close();
      });

    await T('TAPGO Perform layout › Perform › Tapping a song: today’s row, moved here after Chord charts; the search '
      + 'finds it', async () => {
      await open('layout');
      const row = '[data-testid="setting-row-song-tap"]';
      assert.deepEqual(await ev((r) => {
        const e = document.querySelector(r);
        const prev = e.previousElementSibling;
        return { cat: e.closest('.st-panel').dataset.cat, sec: e.closest('.st-section').dataset.section,
          after: prev && prev.dataset.testid };
      }, row), { cat: 'layout', sec: 'perform-layout', after: 'setting-row-chart-view' });
      for (const q of ['tapping', 'tap', 'cue', 'play it at once']) {
        await page.fill('[data-testid="settings-search"]', q);
        await until(() => window.__rig.views.settings.v6.query !== '');
        assert.ok(await ev((r) => window.__rig.views.settings.v6.hits.some((x) => x.el.matches(r)), row),
          `“${q}” finds Tapping a song`);
      }
      await page.fill('[data-testid="settings-search"]', '');
      await until(() => window.__rig.views.settings.v6.query === '');
      await page.click('[data-testid="setting-song-tap"] button[data-value="switch"]');
      await until(() => window.__rig.store.get().settings.songTapAction === 'switch');
      await page.click('[data-testid="setting-song-tap"] button[data-value="cue"]');
      await until(() => !('songTapAction' in window.__rig.store.get().settings));
      await close();
    });

    await T('NEXTSONG Perform layout › Perform › Ignore a double press: on (absent), off is stored, on is absent again',
      async () => {
        await open('layout');
        const sec = await ev(() => document.querySelector('[data-testid="setting-row-press-guard"]').closest('.st-section')
          .dataset.section);
        assert.equal(sec, 'perform-layout');
        await page.click('[data-testid="setting-press-guard"]');
        await until(() => window.__rig.store.get().settings.pressGuard === false);
        await page.click('[data-testid="setting-press-guard"]');
        await until(() => !('pressGuard' in window.__rig.store.get().settings));
        await close();
      });

    await T('UIFIX UI-23: Chips per sound is in Perform layout (Look keeps no empty Perform view); the Song bank '
      + 'entry ends Sounds & Samples and hides until there is a bank', async () => {
      await open('layout');
      const r = await ev(() => {
        const e = document.querySelector('[data-testid="setting-row-perform-chips"]');
        const perf = document.querySelector('#view-settings [data-section="perform"]');
        const samples = document.querySelector('#view-settings [role=tabpanel][data-cat="samples"]');
        const bank = document.querySelector('[data-testid="settings-bank-section"]');
        return { cat: e.closest('.st-panel').dataset.cat, sec: e.closest('.st-section').dataset.section,
          lookPerf: !!perf && !perf.hidden, last: samples.lastElementChild === bank, bankHidden: bank.hidden,
          packs: window.__rig.controller.patchPacks?.()?.bankSongs || 0 };
      });
      assert.deepEqual(r, { cat: 'layout', sec: 'perform-layout', lookPerf: false, last: true,
        bankHidden: r.packs === 0, packs: r.packs });
      for (const q of ['chips', 'chips per sound']) {
        await page.fill('[data-testid="settings-search"]', q);
        await until(() => window.__rig.views.settings.v6.query !== '');
        const hits = await ev(() => window.__rig.views.settings.v6.hits.map((x) => [x.cat, x.el.dataset.testid || '']));
        assert.ok(hits.some(([c, t]) => c === 'layout' && t === 'setting-row-perform-chips'), `“${q}”: ${hits}`);
        assert.ok(!hits.some(([c]) => c === 'look'), `“${q}”: nothing in Look (${hits})`);
      }
      await page.fill('[data-testid="settings-search"]', 'song bank');
      await until(() => window.__rig.views.settings.v6.query !== '');
      if (!r.packs) {
        assert.ok(!(await ev(() => window.__rig.views.settings.v6.hits.some((x) => x.cat === 'samples'
          && x.el.closest('[data-section="songbank"]')))), 'a hidden Song bank entry is not a search hit');
      }
      await page.fill('[data-testid="settings-search"]', '');
      await until(() => window.__rig.views.settings.v6.query === '');
      await close();
    });

    await T('DESIGN-P UI-4: the reverb is "Room" in Settings (Chips per sound, the Learn table); the computer '
      + 'keyboard\'s sustain key stays the spacebar', async () => {
      await open('layout');
      assert.match(await page.textContent('[data-testid="setting-row-perform-chips"]'), /2 = Room and Echo only/);
      await close();
      await open('keyboards');
      const hint = await ev(() => [...document.querySelectorAll('#view-settings [data-section="keyboard"] .st-hint')]
        .map((e) => e.textContent).join(' '));
      assert.match(hint, /spacebar = sustain/);
      assert.doesNotMatch(hint, /Space = sustain/);
      const words = await ev(() => document.getElementById('view-settings').innerText);
      assert.doesNotMatch(words, /\bSpace (level|and Echo)\b/, 'no "Space" for the reverb');
      await close();
    });

    await T('UIFIX UI-24: no developer words: no Pianoteq default under Dynamics, no “as in 1.x”, a one-line Esc '
      + 'always panics', async () => {
      await open('keyboards');
      const r = await ev(() => {
        const t = (sel) => document.querySelector(sel)?.closest('.st-row, .st-section')?.textContent || '';
        const esc = document.querySelector('[data-testid="setting-row-esc-panics"]');
        const hint = esc.querySelector('.st-hint');
        const lh = parseFloat(getComputedStyle(hint).lineHeight) || 18;
        return { dyn: document.querySelector('[data-testid="dynamic-range-span"]').textContent,
          tap: t('[data-testid="setting-row-song-tap"]'), esc: hint.textContent,
          escLines: Math.round(hint.getBoundingClientRect().height / lh) };
      });
      assert.doesNotMatch(r.dyn, /Pianoteq/);
      assert.doesNotMatch(r.tap, /1\.x/);
      // it took five lines of the label column at 1280 px; now a short line (two in that narrow column)
      assert.ok(r.esc.length <= 70 && r.escLines <= 2, `Esc hint: ${r.escLines} lines (${r.esc})`);
      await close();
    });

    await T('search: filters categories and rows by label / hint, Enter jumps on, Esc clears (and only then closes)',
      async () => {
        await open('sound');
        await page.fill('[data-testid="settings-search"]', 'pedal');
        await until(() => /of \d+|found/.test(document.querySelector('[data-testid="settings-search-count"]')
          .textContent));
        const r = await ev(() => ({
          hits: window.__rig.views.settings.v6.hits.map((x) => x.cat),
          nohit: [...document.querySelectorAll('#view-settings .st-tab.v6-st-nohit')].map((t) => t.dataset.cat),
          cur: window.__rig.views.settings.category,
        }));
        assert.ok(r.hits.includes('keyboards'), 'the Sustain pedal row');
        assert.ok(r.nohit.includes('look') && r.nohit.includes('about'), `categories without a match hide: ${r.nohit}`);
        // Enter until the Keyboards category: the Sustain pedal row is marked, Touch is filtered out
        for (let i = 0; i < 6 && (await ev(() => window.__rig.views.settings.category)) !== 'keyboards'; i++) {
          await page.press('[data-testid="settings-search"]', 'Enter');
        }
        assert.equal(await ev(() => window.__rig.views.settings.category), 'keyboards');
        const kb = await ev(() => {
          const p = document.querySelector('[data-testid="settings-panel-keyboards"]');
          const rows = [...p.querySelectorAll('.st-row')];
          const vis = (e) => !!(e.offsetWidth || e.offsetHeight);
          return { pedal: rows.filter((x) => /Sustain pedal/.test(x.textContent)).map(vis),
            touch: rows.filter((x) => /^Touch/.test(x.textContent)).map(vis) };
        });
        assert.deepEqual(kb.pedal, [true]);
        assert.deepEqual(kb.touch, [false]);
        // a row in a closed Advanced opens it while searching; clearing closes it again
        await page.fill('[data-testid="settings-search"]', 'mono output');
        await until(() => window.__rig.views.settings.category === 'sound');
        assert.equal(await ev(() => document.querySelector('[data-testid="settings-advanced-sound"]').open), true);
        // nothing found: the whole list stays
        await page.fill('[data-testid="settings-search"]', 'zzqx');
        assert.equal(await page.textContent('[data-testid="settings-search-count"]'), 'No match');
        assert.equal(await ev(() => document.querySelectorAll('#view-settings .st-tab.v6-st-nohit').length), 0);
        await page.fill('[data-testid="settings-search"]', 'ember');
        assert.equal(await ev(() => window.__rig.views.settings.category), 'look', 'theme names are found');
        await page.keyboard.press('Escape');
        await until(() => window.__rig.views.settings.v6.query === '');
        assert.equal(await ev(() => window.__rig.views.settings.isOpen), true, 'the first Esc only clears the search');
        assert.equal(await ev(() => document.querySelectorAll('.v6-st-miss, .v6-st-nohit, .v6-st-hit').length), 0);
        assert.equal(await ev(() => document.querySelector('[data-testid="settings-advanced-sound"]').open), false);
        await page.keyboard.press('Escape');
        await until(() => !window.__rig.views.settings.isOpen);
      });

    // U-CVD (D32): Look › Colour-blind colours, the same row as today's Settings, restyled; searchable by its label,
    // its words and its other names (US spelling, the deficiencies); Look's summary says when it is on
    await T('U-CVD Look › Colour-blind colours: found by search ("colour blind", "color blind", "tritanopia"), '
      + 'writes settings.cvd, the class follows, the Look summary says it', async () => {
      await open('sound');
      for (const q of ['colour blind', 'color blind', 'tritanopia', 'blue yellow']) {
        await page.fill('[data-testid="settings-search"]', q);
        await until(() => window.__rig.views.settings.v6.hits.some((x) => x.el.matches('[data-testid="setting-row-cvd"]')),
          null, 5000).catch(() => {});
        const hits = await ev(() => window.__rig.views.settings.v6.hits
          .map((x) => x.el.dataset.testid || '').filter((t) => t === 'setting-row-cvd'));
        assert.deepEqual(hits, ['setting-row-cvd'], `"${q}" finds the row`);
      }
      for (let i = 0; i < 6 && (await ev(() => window.__rig.views.settings.category)) !== 'look'; i++) {
        await page.press('[data-testid="settings-search"]', 'Enter');
      }
      assert.equal(await ev(() => window.__rig.views.settings.category), 'look');
      await page.keyboard.press('Escape');
      await until(() => window.__rig.views.settings.v6.query === '');
      await cat('look');
      const seg = '[data-testid="setting-cvd"]';
      assert.equal(await page.getAttribute(`${seg} [data-value="off"]`, 'aria-checked'), 'true');
      await page.click(`${seg} [data-value="by"]`);
      await until(() => window.__rig.store.get().settings.cvd === 'by'
        && document.documentElement.classList.contains('cvd-by'));
      await until(() => document.querySelector('[data-testid="settings-sum-look"]').textContent
        === 'Sanctuary · dark · blue–yellow colours');
      await page.click(`${seg} [data-value="off"]`);
      await until(() => !('cvd' in window.__rig.store.get().settings)
        && !/cvd-/.test(document.documentElement.className));
      await until(() => document.querySelector('[data-testid="settings-sum-look"]').textContent === 'Sanctuary · dark');
      await close();
    });
    await T('deep links land where they did (1.x names, aliases) and on the new categories', async () => {
      const want = {
        learn: 'midilearn', 'midi-learn': 'midilearn', midilearn: 'midilearn', layout: 'layout', appearance: 'look',
        theme: 'look', menubar: 'look', perform: 'look', pads: 'samples', bank: null, samples: 'samples',
        backups: 'library', 'voice-limit': 'sound', midi: 'keyboards', keyboard: 'keyboards', 'esc-panics': null,
        about: 'about', diagnostics: 'about',
      };
      for (const [s, c] of Object.entries(want)) {
        if (!c) continue;
        await open(s);
        assert.equal(await ev(() => window.__rig.views.settings.category), c, `open({section:'${s}'})`);
        await close();
      }
      await open('voice-limit');
      assert.equal(await ev(() => document.querySelector('[data-testid="settings-advanced-sound"]').open), true);
      await close();
      // U7a (D17): with the v6 Perform, 'bank' is the Song bank browser over the stage; Settings stays closed
      await ev(() => window.__rig.ctx.openSettings({ section: 'bank' }));
      await until(() => window.__rig.views.v6?.bank?.isOpen === true);
      assert.equal(await ev(() => window.__rig.views.settings.isOpen), false);
      await ev(() => window.__rig.views.v6.bank.close());
    });

    await T('lane-privacy: About shows today’s privacy link (the same node), and search finds it', async () => {
      await open('about');
      const sel = '#view-settings [role=tabpanel][data-cat="about"] [data-testid="about-privacy"]';
      assert.ok(await page.isVisible(sel), 'the link shows in the v6 About');
      assert.equal(await page.getAttribute(sel, 'href'), 'https://ryanmye.github.io/worship-rig/privacy.html');
      assert.equal(await page.getAttribute(sel, 'target'), '_blank');
      const hits = await ev(() => {
        const v6 = window.__rig.views.settings.v6;
        const n = v6.search('privacy');
        const cats = v6.hits.map((x) => x.cat);
        v6.search('');
        return { n, cats };
      });
      assert.ok(hits.n > 0 && hits.cats.includes('about'), `search "privacy" finds About: ${JSON.stringify(hits)}`);
      await close();
    });

    await T('Look: theme preview cards apply themes (and Daylight’s Day / Stage / Auto stays)', async () => {
      await open('appearance');
      assert.equal(await ev(() => document.querySelectorAll('#view-settings .st-theme .v6-tprev').length), 8);
      await page.click('[data-testid="theme-card-ember"]');
      await until(() => window.__rig.store.get().settings.theme === 'ember'
        && document.documentElement.dataset.theme === 'ember');
      await page.click('[data-testid="theme-card-daylight-day"]');
      await until(() => document.documentElement.dataset.theme === 'daylight-day');
      assert.equal(await ev(() => !document.querySelector('.st-row-light').hidden), true);
      await page.click('[data-testid="theme-card-sanctuary"]');
      await until(() => document.documentElement.dataset.theme === 'sanctuary');
      await close();
    });

    await T('screenshots: every category at 1280×800 (Sanctuary), search, Sanctuary Day', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open('sound');
      const cats = await tabCats();
      for (const c of cats) {
        await cat(c);
        await clean();
        await page.waitForTimeout(150);
        await page.screenshot({ path: path.join(OUT, `u6-${c}-1280.png`) });
      }
      await page.fill('[data-testid="settings-search"]', 'pedal');
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(OUT, 'u6-search-1280.png') });
      await page.keyboard.press('Escape');
      await ev(() => window.__rig.store.set('settings.theme', 'sanctuary-day'));
      await until(() => document.documentElement.dataset.theme === 'sanctuary-day');
      for (const c of ['look', 'layout']) {
        await cat(c);
        await clean();
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(OUT, `u6-${c}-1280-sanctuary-day.png`) });
      }
      await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
      await close();
    });

    await T('iPad portrait 820×1180: the categories drill in (list → category with back), a deep link opens its '
      + 'category', async () => {
      await page.setViewportSize({ width: 820, height: 1180 });
      await open();
      await until(() => window.__rig.views.settings.v6.drill === 'list');
      assert.equal(await ev(() => getComputedStyle(document.querySelector('#view-settings .st-body')).display), 'none');
      assert.equal(await ev(() => document.querySelector('#view-settings .st-nav').getAttribute('aria-orientation')),
        'vertical');
      await clean();
      await page.screenshot({ path: path.join(OUT, 'u6-ipad-list-820.png') });
      await cat('look');
      await until(() => window.__rig.views.settings.v6.drill === 'detail');
      assert.equal(await page.textContent('[data-testid="settings-crumb"]'), 'Look');
      await clean();
      await page.screenshot({ path: path.join(OUT, 'u6-ipad-look-820.png') });
      await page.click('[data-testid="settings-back"]');
      await until(() => window.__rig.views.settings.v6.drill === 'list');
      await close();
      await open('pads');
      await until(() => window.__rig.views.settings.v6.drill === 'detail'
        && window.__rig.views.settings.category === 'samples');
      await close();
      await page.setViewportSize({ width: 1280, height: 800 });
      await open();
      await until(() => window.__rig.views.settings.v6.drill === null);
      await close();
    });

    await T('UI6-U6 skeptic F1: search never lands on a row today’s code hides (Daylight’s Light row, the empty Song '
      + 'bank)', async () => {
      await open('sound');
      assert.equal(await ev(() => window.__rig.store.get().settings.theme), 'sanctuary');
      // Sanctuary has no Day / Stage / Auto: today hides the Light row, so its words are no match
      assert.equal(await ev(() => window.__rig.views.settings.v6.search('auto follows')), 0);
      assert.equal(await page.textContent('[data-testid="settings-search-count"]'), 'No match');
      const hidden = await ev(() => {
        const out = [];
        for (const q of ['auto', 'stage', 'light', 'bank', 'mac']) {
          for (const x of window.__rig.views.settings.v6.search(q) ? window.__rig.views.settings.v6.hits : []) {
            const panel = x.el.closest('.st-panel');
            for (let e = x.el; e && e !== panel; e = e.parentElement) if (e.hidden) out.push(`${q}: ${e.className}`);
          }
        }
        window.__rig.views.settings.v6.search('');
        return out;
      });
      assert.deepEqual(hidden, [], 'no hit inside an element today’s code hides');
      // Daylight shows the row: then it is found, and on screen
      await ev(() => window.__rig.store.set('settings.theme', 'daylight-day'));
      await until(() => document.documentElement.dataset.theme === 'daylight-day');
      assert.equal(await ev(() => window.__rig.views.settings.v6.search('auto follows')), 1);
      assert.equal(await ev(() => document.querySelector('.v6-st-cur').getClientRects().length > 0), true);
      await ev(() => window.__rig.views.settings.v6.search(''));
      await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
      await until(() => document.documentElement.dataset.theme === 'sanctuary');
      await close();
    });

    await T('UI6-U6 skeptic F2: at 820×1180, Enter / Space on a category drills in with the focus on “‹ Settings”',
      async () => {
        await page.setViewportSize({ width: 820, height: 1180 });
        try {
          await open();
          await until(() => window.__rig.views.settings.v6.drill === 'list');
          for (const k of ['Enter', 'Space']) {
            await page.focus('#view-settings [role=tab][data-cat="look"]');
            await page.keyboard.press(k);
            await until(() => window.__rig.views.settings.v6.drill === 'detail');
            assert.equal(await ev(() => document.activeElement?.dataset.testid), 'settings-back',
              `${k}: the focus stays in the dialog, on the back button`);
            await page.keyboard.press('Enter'); // back to the list, focus on the row it came from
            await until(() => window.__rig.views.settings.v6.drill === 'list');
            assert.equal(await ev(() => document.activeElement?.dataset.cat), 'look');
          }
          await close();
        } finally {
          await page.setViewportSize({ width: 1280, height: 800 });
        }
      });

    await T('UI6-U6 skeptic F3: the learned list’s Forget buttons hold no listeners once re-rendered (no journal '
      + 'growth while the flag stays on)', async () => {
      // count click listeners added to / removed from Forget buttons from here on
      await ev(() => {
        const P = EventTarget.prototype;
        const add = P.addEventListener;
        const rem = P.removeEventListener;
        const live = new Map();
        window.__forget = { live, add, rem };
        P.addEventListener = function (type, fn, o) {
          if (this instanceof Element && this.classList.contains('v6-st-forget')) {
            live.set(this, (live.get(this) || 0) + 1);
          }
          return add.call(this, type, fn, o);
        };
        P.removeEventListener = function (type, fn, o) {
          if (this instanceof Element && live.has(this)) live.set(this, live.get(this) - 1);
          return rem.call(this, type, fn, o);
        };
      });
      try {
        await ev(() => {
          window.__rig.store.setMidiLearn('slots.0.gain', { cc: 20, channel: 0 });
          window.__rig.store.setMidiLearn('swell', { cc: 21, channel: 0 });
        });
        for (let i = 0; i < 4; i++) {
          await open('midilearn');
          await close();
        }
        const held = await ev(() => [...window.__forget.live].filter(([b, n]) => n > 0 && !b.isConnected).length);
        assert.equal(held, 0, 'detached Forget buttons still listened to (held by the undo journal)');
        // Forget still works (one delegated listener)
        await open('midilearn');
        await page.click('[data-testid="settings-learned"] .v6-st-forget[data-control="swell"]');
        await until(() => !window.__rig.store.get().settings.midiLearn.swell);
        await page.click('[data-testid="settings-learned"] .v6-st-forget[data-control="slots.0.gain"]');
        await until(() => !window.__rig.store.get().settings.midiLearn['slots.0.gain']);
        await close();
      } finally {
        await ev(() => {
          EventTarget.prototype.addEventListener = window.__forget.add;
          EventTarget.prototype.removeEventListener = window.__forget.rem;
        });
      }
    });

    await T('UI6-U6 skeptic F5: Daylight Day: the accent-filled Learn… keeps its ink readable (≥ 4.5:1)', async () => {
      await ev(() => window.__rig.store.set('settings.theme', 'daylight-day'));
      await until(() => document.documentElement.dataset.theme === 'daylight-day');
      try {
        await open('midilearn');
        const r = await ev(() => {
          const b = document.querySelector('[data-testid="settings-learn-new"]');
          const cs = getComputedStyle(b);
          const cv = document.createElement('canvas');
          cv.width = cv.height = 1;
          const g = cv.getContext('2d', { willReadFrequently: true });
          const rgb = (c) => {
            g.clearRect(0, 0, 1, 1);
            g.fillStyle = '#000';
            g.fillStyle = c;
            g.fillRect(0, 0, 1, 1);
            return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          const L = ([x, y, z]) => 0.2126 * lin(x) + 0.7152 * lin(y) + 0.0722 * lin(z);
          const ratio = (a, c) => {
            const [hi, lo] = [L(a), L(c)].sort((p, q) => q - p);
            return (hi + 0.05) / (lo + 0.05);
          };
          const stops = cs.backgroundImage.match(/(rgba?|oklab|oklch|color|lab|lch)\([^()]*\)|#[0-9a-f]{3,8}/gi) || [];
          const fg = rgb(cs.color);
          return stops.map((s) => Math.round(ratio(fg, rgb(s)) * 100) / 100);
        });
        assert.ok(r.length >= 1, 'a filled button');
        assert.ok(r.every((x) => x >= 4.5), `Learn… ink vs its fill: ${r.join(' / ')} (≥ 4.5)`);
        await close();
      } finally {
        await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
        await until(() => document.documentElement.dataset.theme === 'sanctuary');
      }
    });

    // TOUCH (D43): Keyboards & MIDI in the v6 Settings: Dynamics in dB and the calibration editor (the same nodes as
    // today's Settings, restyled), found by search, readable in the colour-blind modes and on a Day theme
    await T('TOUCH: Dynamics (dB) and the calibration editor in the v6 Settings: search, paste, colour-blind, Day',
      async () => {
        await open('sound');
        for (const q of ['dynamics', 'pianoteq', 'calibrate']) {
          await page.fill('[data-testid="settings-search"]', q);
          await until(() => window.__rig.views.settings.v6.hits.some((x) => x.cat === 'keyboards'), null, 5000);
        }
        await page.keyboard.press('Escape');
        await until(() => window.__rig.views.settings.v6.query === '');
        await cat('keyboards');
        assert.equal(await ev(() => !!document.querySelector('.v6-st [data-testid="setting-dynamic-range"]')), true);
        await page.locator('[data-testid="setting-dynamic-range"]').fill('45');
        await until(() => window.__rig.store.get().settings.dynamicRange === 4.5);
        assert.equal(await page.textContent('[data-testid="dynamic-range-value"]'), '45 dB');
        const row = '.st-kbs [data-keyboard="@computer"]';
        await page.click(`${row} .st-kb-touch`);
        await until((r) => !document.querySelector(`${r} .st-kb-edit`).hidden, row);
        const FP10 = 'Velocity = [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127]';
        await page.fill(`${row} [data-testid="cal-text"]`, FP10);
        await page.click(`${row} .st-cal-use`);
        await until(() => window.__rig.store.get().settings.keyboards?.['@computer']?.velocity?.in.length === 7);
        const look = () => ev((r) => {
          const pt = getComputedStyle(document.querySelector(`${r} .st-cal-pt`));
          const g = document.querySelector(`${r} .st-cal-graph`).getBoundingClientRect();
          return { fill: pt.fill, stroke: pt.stroke, w: Math.round(g.width) };
        }, row);
        const dark = await look();
        assert.ok(dark.w >= 200, `the graph has room (${dark.w} px)`);
        for (const cvd of ['rg', 'by']) {
          await ev((c) => window.__rig.store.set('settings.cvd', c), cvd);
          await until((c) => document.documentElement.classList.contains(`cvd-${c}`), cvd);
          const l = await look();
          assert.notEqual(l.stroke, 'none', `points keep their ring (${cvd})`);
          assert.notEqual(l.fill, 'none');
        }
        await page.locator(`${row} .st-kb-edit`).scrollIntoViewIfNeeded();
        await page.locator('.st-kbs').screenshot({ path: path.join(OUT, 'v6-keyboards-calibrate-cvd-by.png') });
        await ev(() => window.__rig.store.set('settings.cvd', null));
        await ev(() => window.__rig.store.set('settings.theme', 'daylight-day'));
        await until(() => document.documentElement.dataset.theme === 'daylight-day');
        const day = await look();
        assert.notEqual(day.stroke, dark.stroke, 'the ring follows the theme (--text)');
        await page.locator('.st-kbs').screenshot({ path: path.join(OUT, 'v6-keyboards-calibrate-day.png') });
        await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
        await until(() => document.documentElement.dataset.theme === 'sanctuary');
        await page.locator('.st-kbs').screenshot({ path: path.join(OUT, 'v6-keyboards-calibrate.png') });
        await page.click(`${row} .st-kb-std`);
        await ev(() => window.__rig.store.set('settings.dynamicRange', null));
        await until(() => !('keyboards' in window.__rig.store.get().settings));
        await page.click(`${row} .st-kb-touch`);
        await close();
      });

    // TOUCH2 (D48): the same parts in the v6 Settings, with the colour-blind modes and a Day theme
    await open();
    await touch2SettingsTests({ T, page, ev, until, cat, assert, mode: 'v6', look: true,
      shot: (name) => page.locator('.st-kbs').screenshot({ path: path.join(OUT, `${name}.png`) }) });
    await close();
    // TOUCH3 (D51): starter curves, the first-connection offer and "Shape is on", colour-blind modes and Day
    await open();
    await touch3SettingsTests({ T, page, ev, until, cat, assert, mode: 'v6', look: true,
      shot: (name) => page.locator('.st-kbs').screenshot({ path: path.join(OUT, `${name}.png`) }) });
    await close();

  } finally {
    await T('zero console.error', async () => {
      assert.deepEqual(errors, []);
    });
    await context.close();
    await server.close();
  }
  await runMacPart({ browser, createServer, ROOT, OUT, results });
}

/** The Mac-app category order and summaries on the settings fixture (repo root served) with a fake window.rig. */
async function runMacPart({ browser, createServer, ROOT, OUT, results }) {
  const mode = 'v6';
  const server = createServer({ appDir: ROOT, port: 0 });
  const info = await server.listen();
  const origin = `http://127.0.0.1:${info.port}`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await pinTheme(context, 'sanctuary');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
  await context.addInitScript(() => {
    window.rig = { isElectron: true, getInfo: async () => ({ version: '2.0.0', electron: '44', port: 8438 }),
      backupNow: async () => (window.__backupFails ? { error: 'disk full' } : { path: '/tmp/rig.json' }) };
    const raw = localStorage.getItem('rig.v1');
    const lib = raw ? JSON.parse(raw) : { schema: 1, songs: {}, setlists: {}, meta: {}, settings: {} };
    lib.settings = { ...(lib.settings || {}), uiV6: true };
    localStorage.setItem('rig.v1', JSON.stringify(lib));
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const name = 'Mac app (fixture, fake rig): Mac category before About, summaries "menu bar off · updates on" and the '
    + 'version; zero console.error';
  const t0 = Date.now();
  try {
    await page.goto(`${origin}/test/phase2/settings/fixture.html`);
    await page.waitForFunction(() => !!window.__rig?.views?.settings?.v6, null, { timeout: 30000 });
    await waitRigReady(page, { timeout: 30000 });
    await page.evaluate(() => window.__rig.ctx.openSettings({ section: 'mac' }));
    await page.waitForFunction(() => window.__rig.views.settings.category === 'mac');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#view-settings [role=tab]')]
      .map((t) => t.dataset.cat)), ['sound', 'keyboards', 'midilearn', 'samples', 'layout', 'look', 'library', 'mac',
      'about']);
    await page.waitForFunction(() => document.querySelector('[data-testid="settings-sum-about"]').textContent
      === 'Version 2.0.0', null, { timeout: 5000 });
    assert.equal(await page.textContent('[data-testid="settings-sum-mac"]'), 'menu bar off · updates on');
    assert.match(await page.textContent('[data-testid="settings-sum-library"]'), /songs · automatic backups$/);
    // UI6-U6 skeptic F6: Back up now updates the summary at once (no store write needed); a failed one does not
    await page.evaluate(() => window.__rig.views.settings._debug.showCategory('about'));
    await page.evaluate(() => {
      window.__backupFails = true;
      [...document.querySelectorAll('#view-settings button')].find((b) => b.textContent.trim() === 'Back up now')
        .click();
    });
    await page.waitForTimeout(300);
    assert.match(await page.textContent('[data-testid="settings-sum-library"]'), /songs · automatic backups$/,
      'F6: a failed backup is not "backed up"');
    await page.evaluate(() => {
      window.__backupFails = false;
      [...document.querySelectorAll('#view-settings button')].find((b) => b.textContent.trim() === 'Back up now')
        .click();
    });
    await page.waitForTimeout(150); // a frame or two; no store write or status event is waited for
    assert.equal(await page.textContent('[data-testid="settings-sum-library"]'), 'backed up just now');
    await page.evaluate(() => window.__rig.views.settings._debug.showCategory('mac'));
    await page.screenshot({ path: path.join(OUT, 'u6-mac-1280.png') });
    assert.deepEqual(errors, []);
    results.push({ mode, name, ok: true });
    console.log(`  ✓ [${mode}] ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.push({ mode, name, ok: false, err });
    console.log(`  ✗ [${mode}] ${name}\n      ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 6)
      .join('\n      ')}`);
  } finally {
    await context.close();
    await server.close();
  }
}
