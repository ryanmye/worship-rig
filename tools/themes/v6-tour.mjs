// UI v6 U8b: shoot and contrast-audit every v6 screen in every theme (native/docs/lanes/UI6-build-plan.md U8). The
// measuring is tools/themes/audit-lib.mjs (the same code as shoot.mjs, today's screens), with its non-text half on:
// text 4.5 / 3 large, focus rings and textless control boundaries 3 (WCAG 1.4.3 / 1.4.11).
// Used by the CLI (tools/themes/shoot-v6.mjs) and the ui-v6-themes suite (test/phase2/ui-v6-themes/run.mjs).
//
// One fresh browser context per theme, 1280 × 800, the theme pinned before boot the way the app stores it (mirror +
// settings.theme), settings.uiV6 on; a temp My Samples folder with one bank pack (two invented songs) so the Song bank
// has something to browse and try. The states (STATES below) are visited in order; each one is shot, audited and left.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit } from './audit-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'package.json'));
const { THEMES, byId } = await import(path.join(ROOT, 'app/js/shared/themes.js'));
const { blankSong } = await import(path.join(ROOT, 'app/js/presets.js'));
const { defaultSlot } = await import(path.join(ROOT, 'app/js/shared/params.js'));
const { MIDI_PERMISSIONS, pinTheme } = await import(path.join(ROOT, 'test/integration/lib.mjs'));

/** The instruments the 2- and 7-instrument shots use (the ui-v6 suite's screenshot set). */
const INSTRUMENTS = [['sampler', 'salamander-piano'], ['synth', 'warm-pad'], ['synth', 'sub-bass'],
  ['synth', 'strings'], ['sampler', 'ep-rhodes'], ['synth', 'square-lead'], ['organ', 'church']];
// written for this audit (never real lyrics)
const CHART = ['{title: Tile Counter}', '{key: G}', '{c: Verse 1}', '[G]Counting every [D/F#]tile along the [Em]hall',
  '[Em]Steady [C]feet and [D]slow', '{soc}', '[C]Count a[G]gain, [D]count a[Em]gain', '{eoc}', '{c: Bridge}',
  '[Em]Nothing [C]holds', '{chorus}'].join('\n');
const NOTES = 'Intro: pad only, 4 bars.\nVerse 1: piano in, soft.\nChorus: full, bass up.\nEnd on the drone.';

/** A temp My Samples folder with one bank pack (invented songs, built-in instruments). */
function bankFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-u8b-'));
  const pack = path.join(dir, 'Samples', 'audit-pack');
  fs.mkdirSync(path.join(pack, 'songs'), { recursive: true });
  fs.writeFileSync(path.join(pack, 'pack.json'), JSON.stringify({ mode: 'bank', name: 'Audit pack' }));
  const song = (name, pc, tempo, inst) => {
    const s = blankSong({ name, playIn: pc, hearIn: pc, tempo });
    s.patch.slots = inst.map((k, i) => defaultSlot(i, { type: INSTRUMENTS[k][0], id: INSTRUMENTS[k][1] }));
    return s;
  };
  const songs = [
    ['lantern.json', song('Lantern Hymn', 3, 68, [0, 1, 3]), { title: 'Lantern Hymn', artist: 'Northgate Testers',
      originalKey: 'Eb', bpm: 68, timeSig: '6/8', tags: ['hymn', 'gentle'] }],
    ['harbour.json', song('Harbour Light', 7, 128, [4, 5, 2]), { title: 'Harbour Light', artist: 'River Testhall',
      originalKey: 'G', bpm: 128, tags: ['upbeat'] }],
  ];
  for (const [f, s, bank] of songs) {
    fs.writeFileSync(path.join(pack, 'songs', f), JSON.stringify({ app: 'worship-rig', kind: 'song', schema: 2, song: s,
      bank }));
  }
  return { root: path.join(dir, 'Samples'), first: 'audit-pack:lantern.json', cleanup: () => fs.rmSync(dir,
    { recursive: true, force: true }) };
}

// ------------------------------------------------------------------------------------------------ page helpers
const tid = (id) => `[data-testid="${id}"]`;
const mk = (page) => {
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const until = (fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
  const settled = () => until(() => {
    const { controller, store } = window.__rig;
    return controller.status.songId === store.get().settings.currentSongId && !controller.status.loading;
  }, null, 240000);
  const setSlots = (n) => ev(({ n: count, list }) => {
    const { store } = window.__rig;
    const id = store.currentSong().id;
    while (store.currentSong().patch.slots.length < count) store.addSlot(id);
    while (store.currentSong().patch.slots.length > count) store.removeSlot(id);
    list.slice(0, count).forEach(([type, iid], i) => {
      const ref = { type, id: iid };
      if (store.currentSong().patch.slots[i]) store.set(`songs.${id}.patch.slots.${i}.instrument`, ref);
      else store.set(`songs.${id}.patch.slots.${i}`, { instrument: ref });
    });
  }, { n, list: INSTRUMENTS });
  const hold = () => ev(() => {
    const p = window.__rig.controller.perform;
    for (const n of [48, 55, 60, 64, 67]) p.noteOn(n, 100);
  });
  const release = () => ev(() => window.__rig.controller.perform.releaseAll());
  const toPerform = async () => {
    await ev(() => {
      window.__rig.ctx.closeSettings?.();
      window.__rig.ctx.setView('perform');
    });
    await until(() => document.body.dataset.view === 'perform');
  };
  const toEdit = async (block) => {
    await ev(() => window.__rig.ctx.setView('edit'));
    await until(() => document.body.dataset.view === 'edit' && !!window.__rig.views.edit?._debug?.v6);
    if (block) await ev((b) => window.__rig.views.edit.editState.select(b), block);
    await page.waitForTimeout(300);
  };
  const editCat = async (cat) => {
    await page.click(tid(`v6e-cat-${cat}`));
    await until((c) => document.querySelector('[data-testid="v6e-ccont"]')?.dataset.cat === c, cat);
  };
  const esc = () => page.keyboard.press('Escape');
  return { ev, until, settled, setSlots, hold, release, toPerform, toEdit, editCat, esc };
};

/**
 * The states, in visiting order. `enter` puts the page in the state (throws = the state is reported as not reached),
 * `leave` puts it back. `group` picks the contact sheet's tile.
 * @type {Array<{id:string, enter:(p:object, x:object)=>Promise<void>, leave?:(p:object, x:object)=>Promise<void>}>}
 */
/**
 * IPADFIX: Edit's chooser with some favourites. The tour starred nothing, so a ★ (once a literal #f5c542, 1.1–1.5:1
 * on the day themes' tiles) was never measured. Opens the chooser and stars the selected tile's star and the next
 * ones (real buttons: onFavorite → settings.favoriteInstruments), leaving some ☆ too; closeChooser puts the
 * favourites back.
 */
const STARS = 3;
/** The favourites as they were when this context's chooser opened; null until read (skeptic F4: a failed entry
 * before the read must not restore an earlier context's list). */
let favsBefore = null;
async function openChooser(p, x) {
  favsBefore = null;
  await x.editCat('sound');
  await p.click(tid('v6e-change'));
  await x.until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
  favsBefore = await x.ev(() => window.__rig.store.get().settings.favoriteInstruments || []);
  await x.ev((n) => {
    const tiles = document.querySelector('.v6e-ch-tiles');
    const sel = tiles.querySelector('.v6e-ch-tile.sel')?.parentElement.querySelector('button.v6e-ch-star');
    const pick = [...new Set([sel, ...tiles.querySelectorAll('button.v6e-ch-star')])].filter(Boolean).slice(0, n);
    for (const b of pick) if (b.getAttribute('aria-pressed') === 'false') b.click();
  }, STARS);
  const [on, off] = await x.ev(() => ['true', 'false'].map((v) => document
    .querySelectorAll(`.v6e-ch-tiles button.v6e-ch-star[aria-pressed="${v}"]`).length));
  if (on < 1 || off < 1) throw new Error(`stars: ${on} on, ${off} off (want both)`);
}
async function closeChooser(p, x) {
  if (favsBefore) await x.ev((f) => window.__rig.store.set('settings.favoriteInstruments', f), favsBefore);
  favsBefore = null;
  await x.esc();
  await x.until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
}
let hoverCdp = null;
/**
 * The chooser stars' :hover look on every star at once (the tour moves the pointer away before each shot). Skeptic F2:
 * a real :hover, forced through the DevTools protocol (Chromium, the tour's browser) on each star and on the boxes a
 * pointer over it is also over (its cell, the tiles, the chooser), so every rule a hover reaches applies in the real
 * cascade: a theme's, a cell's, a generic button's. Copying the `.v6e-ch-star:hover` rules missed those.
 * @param {import('playwright').Page} p
 * @param {boolean} on
 * @returns {Promise<number>} the stars forced (0 = the state is not reached)
 */
async function forceStarHover(p, on) {
  if (on && !hoverCdp) {
    hoverCdp = await p.context().newCDPSession(p);
    await hoverCdp.send('DOM.enable');
    await hoverCdp.send('CSS.enable');
  }
  if (!hoverCdp) return 0;
  const { root } = await hoverCdp.send('DOM.getDocument');
  const q = (selector) => hoverCdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
  const stars = (await q('.v6e-ch-tiles button.v6e-ch-star')).nodeIds;
  const around = (await q('[data-testid="v6e-chooser"], .v6e-ch-tiles, .v6e-ch-cell:has(> button.v6e-ch-star)'))
    .nodeIds;
  for (const nodeId of [...stars, ...around]) {
    await hoverCdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: on ? ['hover'] : [] });
  }
  if (!on) {
    await hoverCdp.detach().catch(() => {});
    hoverCdp = null;
  }
  return stars.length;
}

/** C-SHIP skeptic: the chart module request 'chart-loading' holds back, and how it lets it go. */
const CHART_MODULE_URL = '**/js/views/v6/chart/chart.js';
let chartGate = null;
export const STATES = [
  // ---- Perform, 2 instruments, the sidebar on each module (held notes: lit keys, meters)
  { id: 'perform-2', enter: async (p, x) => {
    await x.setSlots(2);
    await x.ev(() => window.__rig.views.v6.sidebar.open('drone'));
    await x.hold();
    await p.waitForTimeout(700);
  } },
  { id: 'perform-2-setlist', enter: async (p, x) => x.ev(() => window.__rig.views.v6.sidebar.open('setlist')) },
  { id: 'perform-2-notes', enter: async (p, x) => x.ev(() => window.__rig.views.v6.sidebar.open('notes')) },
  { id: 'perform-2-click', enter: async (p, x) => x.ev(() => window.__rig.views.v6.sidebar.open('metronome')),
    leave: async (p, x) => x.release() },
  // ---- 7 instruments (scroll + name pills), then the rail folded
  { id: 'perform-7', enter: async (p, x) => {
    await x.setSlots(7);
    await x.ev(() => window.__rig.views.v6.sidebar.open('drone'));
    await x.settled();
  } },
  // the strips scrolled to the end (positions 5 and 6 out from under the edge fade), one muted (the OFF tile)
  { id: 'perform-7-end', enter: async (p, x) => {
    await x.ev(() => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.3.muted`, true);
      document.querySelector('[data-testid="v6-strips"]').scrollLeft = 1e5;
    });
    await p.waitForTimeout(400);
  }, leave: async (p, x) => x.ev(() => {
    const { store } = window.__rig;
    store.set(`songs.${store.currentSong().id}.patch.slots.3.muted`, false);
    document.querySelector('[data-testid="v6-strips"]').scrollLeft = 0;
  }) },
  { id: 'perform-7-rail', enter: async (p, x) => x.ev(() => window.__rig.views.v6.sidebar.collapse()),
    leave: async (p, x) => x.ev(() => window.__rig.views.v6.sidebar.open('drone')) },
  { id: 'quick', enter: async (p) => p.click(tid('v6-quick')), leave: async (p, x) => x.ev(() => window.__rig.views.v6.closeQuick()) },
  { id: 'range-pick', enter: async (p, x) => x.ev(() => window.__rig.views.v6.kb.pick(0)),
    leave: async (p, x) => x.ev(() => window.__rig.views.v6.kb.pick(null)) },
  { id: 'more-menu', enter: async (p) => p.click(tid('v6-more-0')), leave: async (p, x) => x.esc() },
  { id: 'space-pop', enter: async (p) => p.click(tid('v6-space')), leave: async (p, x) => x.esc() },
  { id: 'add-song', enter: async (p, x) => {
    await x.ev(() => window.__rig.views.v6.sidebar.open('setlist'));
    await p.click(tid('v6-sl-add'));
    await x.until(() => !!document.querySelector('[data-testid="v6-addsong"]'));
  }, leave: async (p, x) => {
    await x.esc();
    await x.ev(() => window.__rig.views.v6.sidebar.open('drone'));
  } },
  { id: 'arrange', enter: async (p, x) => {
    await x.setSlots(3);
    await x.ev(() => window.__rig.views.v6.arrange.enter());
    await x.until(() => window.__rig.views.v6.arrange.active);
  }, leave: async (p, x) => x.ev(() => window.__rig.views.v6.arrange.exit()) },
  { id: 'learn', enter: async (p, x) => {
    // one learned control, so a badge shows too
    await x.ev(() => window.__rig.store.set('settings.midiLearn', { 'slots.1.gain': { cc: 21, channel: 0 } }));
    await x.ev(() => window.__rig.views.v6.learn.enter());
    await x.until(() => window.__rig.views.v6.learn.active);
  }, leave: async (p, x) => {
    await x.ev(() => window.__rig.views.v6.learn.exit());
    await x.ev(() => window.__rig.store.set('settings.midiLearn', {}));
  } },
  { id: 'save-snapshot', enter: async (p, x) => {
    await p.click(tid('v6-snap-save'));
    await x.until(() => !!document.querySelector('[data-testid="v6-savesnap"]'));
  }, leave: async (p, x) => x.esc() },
  { id: 'song-menu', enter: async (p, x) => {
    await p.click(tid('v6-songmenu-btn'));
    await x.until(() => !!document.querySelector('[data-testid="v6-songmenu"]'));
  }, leave: async (p, x) => x.esc() },
  { id: 'locked', enter: async (p, x) => x.ev(() => window.__rig.store.set('settings.performLock', true)),
    leave: async (p, x) => x.ev(() => window.__rig.store.set('settings.performLock', false)) },
  // ---- the Song bank: browse, then try (the banner)
  { id: 'bank', enter: async (p, x, f) => {
    await x.ev(() => window.__rig.views.v6.openBank());
    await x.until(() => window.__rig.views.v6.bank?.isOpen === true);
    await x.ev((id) => window.__rig.views.v6.bank.select(id), f.first);
    await p.waitForTimeout(300);
  } },
  { id: 'bank-trying', enter: async (p, x) => {
    await p.click(tid('v6-bank-try'));
    await x.until(() => window.__rig.controller.trial()?.playing === true, null, 60000);
    await x.settled();
  }, leave: async (p, x) => {
    await p.click(tid('v6-try-back'));
    await x.until(() => !window.__rig.controller.trial());
    await x.settled();
  } },
  // ---- Edit
  { id: 'edit-sound', enter: async (p, x) => {
    await x.setSlots(3);
    await x.toEdit('slot:0');
    await x.editCat('sound');
  } },
  { id: 'edit-range', enter: async (p, x) => x.editCat('range') },
  { id: 'edit-eq', enter: async (p, x) => {
    await x.editCat('eq');
    await p.waitForSelector('#view-edit .eqk', { timeout: 20000 });
    await p.waitForTimeout(400);
  } },
  // IPADFIX: with favourites (★ and ☆), then their hover look (the Mac only: a touch screen has no hover)
  { id: 'edit-chooser', enter: openChooser, leave: closeChooser },
  { id: 'edit-chooser-hover', enter: async (p, x) => {
    await openChooser(p, x);
    if (!(await forceStarHover(p, true))) throw new Error('no star to hover');
  }, leave: async (p, x) => {
    await forceStarHover(p, false);
    await closeChooser(p, x);
  } },
  { id: 'edit-drone', enter: async (p, x) => x.toEdit('drone') },
  { id: 'edit-sends', enter: async (p, x) => {
    await x.toEdit('effects');
    await p.click(tid('v6e-effects-cat-sends'));
    await p.waitForTimeout(200);
  } },
  // skeptic UI6-U8b: Effects' Vibe menu (a v6e-imenu, its own 18 + 48 px shadow) was never open in the tour
  { id: 'edit-vibe', enter: async (p, x) => {
    await p.click(tid('v6e-fx-vibe'));
    await x.until(() => !document.querySelector('[data-testid="v6e-fx-vibemenu"]').hidden);
  }, leave: async (p, x) => {
    await x.esc();
    await x.until(() => document.querySelector('[data-testid="v6e-fx-vibemenu"]').hidden);
  } },
  { id: 'edit-master', enter: async (p, x) => x.toEdit('master') },
  // skeptic UI6-U8b: iPad portrait's song drawer (styles-v6-edit.css .drawer-open .v6e-lib, a 20 + 56 px shadow)
  { id: 'edit-drawer', sizes: ['portrait'], enter: async (p, x) => {
    await x.ev(() => window.__rig.views.edit.editState.setDrawer(true));
    await x.until(() => getComputedStyle(document.querySelector('#view-edit .v6e-lib')).position === 'absolute');
  }, leave: async (p, x) => {
    await x.ev(() => window.__rig.views.edit.editState.setDrawer(false));
    await x.toPerform();
  } },
  // ---- Settings: every category, then search ('settings-*' is expanded per category at run time)
  { id: 'settings-*' },
  { id: 'settings-search', enter: async (p, x) => {
    await x.ev(() => window.__rig.ctx.openSettings());
    await x.until(() => window.__rig.views.settings.isOpen);
    await p.fill(tid('settings-search'), 'pedal');
    await p.waitForTimeout(250);
  }, leave: async (p, x) => {
    await x.ev(() => window.__rig.ctx.closeSettings());
    await x.until(() => document.getElementById('view-settings').hidden);
  } },
  // ---- the chart (settings.chartView on): on the stage, in the sidebar, the Edit chart dialog
  // C-SHIP skeptic (D33: charts on by default, loaded when used): the sidebar's Chart module before the chart has
  // loaded (modules.js chartPlaceholder, "Loading the chart…"), held there by holding views/v6/chart/chart.js back
  { id: 'chart-loading', enter: async (p, x) => {
    let open;
    const gate = new Promise((r) => { open = r; });
    chartGate = async () => {
      open();
      await p.waitForTimeout(50);
      await p.unroute(CHART_MODULE_URL);
    };
    await p.route(CHART_MODULE_URL, async (route) => {
      await gate;
      await route.continue();
    });
    await x.ev(() => {
      const k = 'worship-rig.chart';
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) || '{}'), placement: 'side' }));
      window.__rig.views.v6.sidebar.open('chart');
    });
    await x.until(() => !!document.querySelector('[data-testid="v6-chart-loading"]'));
  }, leave: async (p, x) => {
    await chartGate?.();
    chartGate = null;
    await x.until(() => !!window.__rig.views.chart?.state()?.v6, null, 30000);
    await x.ev(() => window.__rig.views.v6.sidebar.open('drone'));
  } },
  { id: 'chart-stage', enter: async (p, x) => {
    await x.ev(() => {
      const { store } = window.__rig;
      const id = store.currentSong().id;
      store.setChart(id, { text: window.__auditChart, format: 'chordpro' });
    });
    await x.ev(() => window.__rig.setChartView(true));
    await x.until(() => !!window.__rig.views.chart?.state()?.v6, null, 30000);
    await x.ev(() => window.__rig.views.chart.show());
    await x.ev(() => window.__rig.views.chart.setPlacement('stage'));
    await x.until(() => !!document.querySelector('[data-testid="v6-chart-stage"]'));
    await p.waitForTimeout(300);
  } },
  { id: 'chart-side', enter: async (p, x) => {
    await x.ev(() => window.__rig.views.chart.setPlacement('side'));
    await x.until(() => !!document.querySelector('[data-testid="v6-chart-side"]'));
    await p.waitForTimeout(300);
  } },
  { id: 'chart-editor', enter: async (p, x) => {
    await p.click(tid('v6-chart-edit'));
    await x.until(() => !!document.querySelector('[data-testid="v6-chart-editor"]'));
    await p.waitForTimeout(400);
  }, leave: async (p, x) => {
    await x.esc();
    await x.until(() => !document.querySelector('[data-testid="v6-chart-editor"]'));
  } },
];
/**
 * Skeptic UI6-U8b: U8a's surfaces (rebased in after the builder's audit): the first-run Start here card (shown at
 * boot in a fresh context, until the first song change), the empty library (its words, its buttons, the lock line
 * under Perform lock). Visited first (the card) and last (the empty library deletes every song).
 */
export const U8A_FIRST = [
  { id: 'start-card', enter: async (p, x) => {
    await x.ev(() => {
      const st = window.__rig.views.v6.start;
      if (!st.shown) st.card.reset();
    });
    await x.until(() => !!document.querySelector('[data-testid="start-card"]:not([hidden])'));
  } },
];
export const U8A_LAST = [
  { id: 'empty-library', enter: async (p, x) => {
    await x.toPerform();
    await x.ev(() => {
      const { store } = window.__rig;
      for (const id of [...store.get().songOrder]) store.deleteSong(id);
    });
    await x.until(() => !!document.querySelector('[data-testid="v6-empty"]:not([hidden])'));
  } },
  { id: 'empty-library-locked', enter: async (p, x) => {
    await x.ev(() => window.__rig.store.set('settings.performLock', true));
    await x.until(() => !!document.querySelector('.v6-empty-lock:not([hidden])'));
  }, leave: async (p, x) => x.ev(() => window.__rig.store.set('settings.performLock', false)) },
];
/**
 * The window sizes (skeptic UI6-U8b): the Mac's 1280 × 800 and the iPad's 820 × 1180 / 1180 × 820 (U8a layouts,
 * styles-v6-ipad.css). The iPad ones are a touch context ((pointer: coarse) matches: the 44 px rules) at scale 1 (the
 * audit reads screenshot pixels by CSS px), with Web MIDI refused so the lamp shows "Not allowed yet" (the Mac run
 * shows "No device").
 */
export const SIZES = {
  mac: { width: 1280, height: 800 },
  portrait: { width: 820, height: 1180, ipad: true, midi: 'blocked' },
  landscape: { width: 1180, height: 820, ipad: true, midi: 'blocked' },
};
/**
 * At the iPad sizes the suite enters only these (skeptic UI6-U8b: U8a's layouts with every overlay whose shadow or
 * place changes there, the Trying banner, the drawer, U8a's surfaces), so 8 themes × 3 sizes fit the suite's budget.
 * The CLI's --ipad-all enters every state (the skeptic's exploratory runs: no other failure at either iPad size).
 */
export const IPAD_STATES = ['start-card', 'perform-2', 'perform-7', 'quick', 'range-pick', 'more-menu', 'space-pop',
  'add-song', 'learn', 'save-snapshot', 'song-menu', 'locked', 'bank', 'bank-trying', 'edit-sound', 'edit-chooser',
  'edit-sends', 'edit-vibe', 'edit-master', 'edit-drawer', 'settings-search', 'chart-loading', 'empty-library',
  'empty-library-locked'];
/** The strips' "more this way" fade (styles-v6.css .v6-sfade::after, 48 px) over a strip scrolled half out. */
const FADES = [{ sel: '.v6-stripsarea.scroll:not(.atend) .v6-sfade', side: 'right', px: 48 }];
/** Fields found without a boundary: Edit's song name is a title with a ✎ beside it (views/v6/edit/edit.js). */
const BOUNDARY_EXEMPT = ['.ev2-song-name'];
/** The contact sheet's four tiles. */
const SHEET = [['perform-2', 'Perform'], ['edit-sound', 'Edit · Sound'], ['settings-sound', 'Settings · Sound'],
  ['bank', 'Song bank']];

/**
 * Shoot + audit the v6 screens.
 * @param {object} o
 * @param {string[]} [o.themes]  theme ids (default: every pickable theme)
 * @param {string} o.out         per theme <out>/<id>/{<state>.png, audit-<state>-1280.json, summary.json}
 * @param {string[]} [o.only]    state ids (prefix match: 'settings' = every Settings category)
 * @param {string} [o.sheets]    contact sheets → <sheets>/<id>.png
 * @param {boolean} [o.ui]       the non-text half (focus rings, boundaries); default true
 * @param {string[]} [o.sizes]   SIZES keys (default ['mac']); a theme × size is one context, keyed '<id>@<size>'
 *                               in the result (the Mac one: '<id>')
 * @param {boolean} [o.u8a]      U8a's surfaces (U8A_FIRST / U8A_LAST); default true
 * @param {number} [o.maxControls]  focusable controls measured per state (audit-lib's default 80)
 * @param {object} [o.auditOpts] passed to audit() (skeptic probes)
 * @param {boolean} [o.ipadAll]  every state at the iPad sizes too (default: IPAD_STATES)
 * @param {string[]} [o.ipadStates]  the states entered at the iPad sizes (default IPAD_STATES)
 * @param {'rg'|'by'} [o.cvd]   U-CVD (D32): Colour-blind colours on (settings.cvd + its mirror, before boot); keys
 *                               the result '<id>+cvd-<type>' and writes to <out>/<id>-cvd-<type>/
 * @param {(s:string)=>void} [o.log]
 * @returns {Promise<{themes:object, totals:{text:number, rings:number, bounds:number, errors:number, missed:number}}>}
 */
export async function shootV6(o) {
  const log = o.log || console.log;
  const ui = o.ui !== false;
  const themes = (o.themes && o.themes.length ? o.themes : THEMES.filter((t) => !t.coming).map((t) => t.id));
  for (const id of themes) if (!byId(id)) throw new Error(`unknown theme ${id}`);
  const want = (id) => !o.only || !o.only.length || o.only.some((k) => id === k || id.startsWith(k));
  const sizes = o.sizes && o.sizes.length ? o.sizes : ['mac'];
  const { chromium } = require('playwright');
  const { createServer } = require(path.join(ROOT, 'server.js'));
  const fx = bankFixture();
  const server = createServer({ appDir: path.join(ROOT, 'app'), port: 0, userSamples: [fx.root], docsDir: null });
  const { url } = await server.listen();
  const origin = new URL(url).origin;
  const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const all = {};
  const totals = { text: 0, rings: 0, bounds: 0, errors: 0, missed: 0 };
  try {
    for (const id of themes) {
      const t = byId(id);
      for (const sz of sizes) {
        const vp = SIZES[sz];
        if (!vp) throw new Error(`unknown size ${sz}`);
        const cv = o.cvd ? `+cvd-${o.cvd}` : '';
        const key = `${sz === 'mac' ? id : `${id}@${sz}`}${cv}`;
        const out = path.join(o.out, o.cvd ? `${id}-cvd-${o.cvd}` : id);
        fs.mkdirSync(out, { recursive: true });
        // the Mac run keeps the builder's file names (<state>.png, audit-<state>-1280.json)
        const tag = sz === 'mac' ? '' : `-${sz}`;
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1,
          colorScheme: t.mode, ...(vp.ipad ? { hasTouch: true, isMobile: true } : {}) });
        await pinTheme(ctx, id);
        if (o.cvd) {
          await ctx.addInitScript((type) => { // after pinTheme's script: the library it wrote, plus settings.cvd
            localStorage.setItem('worship-rig.cvd', type);
            const lib = JSON.parse(localStorage.getItem('rig.v1'));
            lib.settings = { ...lib.settings, cvd: type };
            localStorage.setItem('rig.v1', JSON.stringify(lib));
          }, o.cvd);
        }
        await ctx.grantPermissions([...MIDI_PERMISSIONS], { origin });
        await ctx.addInitScript(([chart]) => { window.__auditChart = chart; }, [CHART]);
        if (vp.midi === 'blocked') {
          await ctx.addInitScript(() => {
            navigator.requestMIDIAccess = async () => { throw new DOMException('no', 'NotAllowedError'); };
          });
        }
        const page = await ctx.newPage();
        const errors = [];
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
        page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
        page.setDefaultTimeout(60000);
        const x = mk(page);
        const sum = { theme: id, size: `${vp.width}x${vp.height}`, shots: {}, missed: {} };
        try {
          await page.goto(`${url}?ui6=1`, { timeout: 120000 });
          await page.waitForFunction(() => !!window.__rig?.views?.v6, null, { timeout: 120000 });
          if (await page.isVisible('#overlay-start')) await page.click('#overlay-start');
          await page.waitForFunction(() => window.__rig.engine.ctx?.state === 'running', null, { timeout: 120000 });
          await x.ev(() => window.__rig.controller.packsReady);
          await x.settled();
          // skeptic UI6-U8b: every sound ready first. While the set was still preparing, the drone's ON tile was
          // caught lit when the colours were read and unlit in the background shot (portrait perform-2: 1.4 : 1)
          await x.until(() => document.getElementById('ready-status')?.classList.contains('on'), null, 240000);
          sum.shown = await x.ev(() => document.documentElement.dataset.theme);
          sum.cvd = await x.ev(() => [...document.documentElement.classList].find((c) => c.startsWith('cvd-')) || null);
          sum.coarse = await x.ev(() => matchMedia('(pointer: coarse)').matches);
          await x.ev((n) => {
            const { store } = window.__rig;
            store.set(`songs.${store.currentSong().id}.notes`, n);
          }, NOTES);
          await x.ev(() => document.fonts.ready);
          // stills only: this box runs at a few fps under load, so transitions would be caught mid-way
          await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; '
            + 'animation-duration: 0s !important; animation-delay: 0s !important; }' });
          const list = [];
          for (const s of [...(o.u8a === false ? [] : U8A_FIRST), ...STATES, ...(o.u8a === false ? [] : U8A_LAST)]) {
            if (s.id !== 'settings-*' || (sz !== 'mac' && !o.ipadAll && !(o.ipadStates || []).some((k) => k.startsWith('settings-')))) {
              list.push(s);
              continue;
            }
            // today's categories, read from the mounted v6 Settings (one state per category)
            await x.ev(() => window.__rig.ctx.openSettings());
            await x.until(() => window.__rig.views.settings.isOpen && !!window.__rig.views.settings.v6);
            const cats = await x.ev(() => [...document.querySelectorAll('#view-settings [role=tab]')]
              .map((b) => b.dataset.cat));
            await x.ev(() => window.__rig.ctx.closeSettings());
            for (const c of cats) {
              list.push({ id: `settings-${c}`, enter: async (p, xx) => {
                await xx.ev(() => window.__rig.ctx.openSettings());
                await xx.until(() => window.__rig.views.settings.isOpen);
                // portrait Settings is a list, then one category (drilled in): the tab is in the list
                await p.click(`#view-settings [role=tab][data-cat="${c}"]`);
                await xx.until((cc) => !document.querySelector(`#view-settings [role=tabpanel][data-cat="${cc}"]`)
                  .hidden, c);
                await xx.ev(() => { for (const b of document.querySelectorAll('.st-body')) b.scrollTop = 0; });
              }, leave: async (p, xx) => {
                await xx.ev(() => window.__rig.ctx.closeSettings());
                await xx.until(() => document.getElementById('view-settings').hidden);
              } });
            }
          }
          const subset = sz === 'mac' || o.ipadAll ? null : new Set(o.ipadStates || IPAD_STATES);
          for (const s of list) {
            if (subset && !subset.has(s.id)) continue;
            if (s.sizes && !s.sizes.includes(sz)) {
              await s.leave?.(page, x); // (edit-drawer's leave goes back to Perform at every size)
              continue;
            }
            const run = want(s.id);
            try {
              // a skipped state is still entered when a later one builds on it (Edit categories, bank → trying)
              await s.enter(page, x, fx);
            } catch (err) {
              sum.missed[s.id] = String(err.message || err).split('\n')[0];
              totals.missed += run ? 1 : 0;
              log(`  [${key}] ${s.id}: not reached (${sum.missed[s.id]})`);
              await s.leave?.(page, x).catch(() => {});
              continue;
            }
            if (run) {
              await x.ev(() => {
                document.getElementById('toasts')?.replaceChildren();
                document.activeElement?.blur?.();
              });
              await page.mouse.move(Math.round(vp.width / 2), 2);
              await page.waitForTimeout(250);
              const file = path.join(out, `${s.id}${tag}.png`);
              await page.screenshot({ path: file });
              const r = await audit(page, { out, label: `${s.id}-${sz === 'mac' ? 1280 : sz}`, shot: file, ui,
                quiet: !o.verbose, fades: FADES, boundaryExempt: BOUNDARY_EXEMPT, maxControls: o.maxControls,
                ...(o.auditOpts || {}) });
              const row = { count: r.count, fails: r.fails, lowest: r.lowest };
              if (r.ui) Object.assign(row, { rings: r.ui.rings, ringFails: r.ui.ringFails.length, bounds: r.ui.bounds,
                boundFails: r.ui.boundFails.length });
              sum.shots[s.id] = row;
              totals.text += r.fails;
              totals.rings += r.ui ? r.ui.ringFails.length : 0;
              totals.bounds += r.ui ? r.ui.boundFails.length : 0;
              const bad = r.fails + (r.ui ? r.ui.ringFails.length + r.ui.boundFails.length : 0);
              log(`  [${key}] ${s.id}: ${r.count} text, ${r.fails} fail` + (r.ui ? ` · rings ${r.ui.rings}/${r.ui.ringFails
                .length} fail · edges ${r.ui.bounds}/${r.ui.boundFails.length} fail` : '') + (bad ? '' : ` · low ${r.lowest}`));
              if (bad) {
                for (const f of r.failRows) log(`      TEXT ${f.cr} < ${f.need} "${f.text}" .${f.cls} ${f.fg} on ${f.bg}`);
                for (const f of r.ui?.ringFails || []) log(`      RING ${f.kind} ${f.cr} <${f.tag}> "${f.text}" .${f.cls} ${f.testid} ${f.ring || 'no visible change'} on ${f.bg || ''}`);
                for (const f of r.ui?.boundFails || []) log(`      EDGE ${f.kind} ${f.cr} (${f.kind === 'field' ? `border ${f.border}, fill ${f.fill}` : `thumb ${f.thumb}`}) <${f.tag}> .${f.cls} ${f.testid} on ${f.bg}`);
              }
            }
            await s.leave?.(page, x);
            await page.waitForTimeout(150);
          }
        } finally {
          sum.errors = [...new Set(errors.filter((e) => !/MIDI|midi|requestMIDIAccess/.test(e)))];
          totals.errors += sum.errors.length;
          fs.writeFileSync(path.join(out, `summary${tag}.json`), JSON.stringify(sum, null, 1));
          all[key] = sum;
          await ctx.close();
        }
        if (o.sheets && sz === 'mac') await contactSheet(browser, out, path.join(o.sheets, `${id}.png`), t.name);
      }
    }
  } finally {
    await browser.close();
    await server.close();
    fx.cleanup();
  }
  return { themes: all, totals };
}

/** Four of the theme's shots in a 2 × 2 grid with captions (full size), as one PNG. */
async function contactSheet(browser, dir, file, name) {
  const tiles = SHEET.filter(([s]) => fs.existsSync(path.join(dir, `${s}.png`)));
  if (!tiles.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const p = await browser.newPage({ viewport: { width: 2580, height: 1700 }, deviceScaleFactor: 1 });
  const img = (s) => `data:image/png;base64,${fs.readFileSync(path.join(dir, `${s}.png`)).toString('base64')}`;
  await p.setContent(`<!doctype html><html><body style="margin:0;background:#222;color:#eee;font:600 20px system-ui">
    <div style="padding:8px 14px">${name} — UI v6 at 1280 × 800</div>
    <div style="display:grid;grid-template-columns:1280px 1280px;gap:20px;padding:0 0 10px 10px">
    ${tiles.map(([s, cap]) => `<figure style="margin:0"><figcaption style="padding:4px 0">${cap}</figcaption>
      <img src="${img(s)}" width="1280" height="800" style="display:block"></figure>`).join('')}
    </div></body></html>`);
  await p.waitForTimeout(200);
  await p.screenshot({ path: file, fullPage: true });
  await p.close();
}
