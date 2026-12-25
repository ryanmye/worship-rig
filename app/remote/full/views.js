// The full remote's views (D49; native/docs/lanes/REMOTE-FULL.md §4.2 R1, §4.5, §9 step 6): the Mac's own v6 views
// (Perform, Edit, the sidebar modules, the chart, the Song bank), mounted unchanged over the mirror store
// (remote-store.js), the remote controller (remote-controller.js) and the engine stub (remote-engine.js), with a
// remote ctx shaped like main.js's. No view is forked. Optional members the views read differently here: step 2's
// ctx.baseline (the Mac's Revert snapshot, R5), so changed dots and Revert agree on every screen, and
// ctx.songListImport = false (views review S7, Ryan 2026-11-29: no CSV song lists from a remote). CONTRACT_CHANGES
// "Full remote: views and layouts (steps 6, 7)" and "Full remote: views review fixes (remote-views-skeptic)".
// The stylesheets the views link by a document-relative href (`./styles-v6.css`) would resolve under /full/ here,
// which the static route never serves: this module links them first, from the build's root, with the attribute each
// view's loader looks for (`data-v6-css`, …), so the loaders find them and add nothing (§4.12).
// What touches Web Audio, MIDI, files or the native shell degrades as §4.5 says: midi, recorder and rig are null, the
// engine is the stub, the controller answers Mac-only members inertly. With `spy` (tests, `?spy=1`) every member a
// view reads that the controller or the engine lacks is recorded (§4.4 "spy test").
// Module boundaries (CLAUDE.md): views write through store.set / helpers and controller.*; nothing here calls an
// engine.
import { mountPerformV6 } from '../../js/views/v6/perform.js';
import { mountEditV6 } from '../../js/views/v6/edit/edit.js';
import { mountChartV6 } from '../../js/views/v6/chart/chart.js';
import { readStoredPrefs, writeStoredPrefs } from '../../js/views/chart/core.js';
import { meter } from '../../js/views/components/meter.js';
import { meterClockStats, wakeMeters } from '../../js/views/components/meterClock.js';
import { VIEW_CSS } from './view-css.js';

export { VIEW_CSS };

/** The build's root (/v/<build>/): every file the views load comes from under it (§4.12). */
export const APP_ROOT = new URL('../../', import.meta.url).href;

/**
 * Engine members a view may feature-detect and the stub leaves out on purpose (§4.5; remote-engine.js ABSENT), plus
 * the engine's private fallbacks the views read when getRuntimeState is missing.
 */
export const ENGINE_DETECTED = Object.freeze(['getEqResponse', 'getSlotPlayRange', 'eqAudition', 'auditionNote',
  'slotAnalysers', 'reloadManifests', 'analyserL', 'analyserR', 'ctx', 'slotLevel', '_fade', 'setParam',
  'soundFx', 'stepPatterns']); // SOUNDFX (D105), SEQ (D106): the Mac's core plays them; the views show them for the remote too
/** Controller members views feature-detect (`typeof controller.x === 'function'`): absent here, by design. */
export const CONTROLLER_DETECTED = Object.freeze(['resumeAudio', 'eqAudition', 'getEqResponse', 'getSlotPlayRange',
  'slotAnalysers', 'auditionNote', 'userSamplePacks', // MENU900: the source tags' pack folders (Mac only)
  'previewInstrument', 'endPreview', // PREVIEW: the chooser's live preview plays on the Mac's keyboard (Mac only)
  'outputRouting', // OUT: the Output row of a sound and the drone; hidden here, the interface is the Mac's
  'midiOutRouting', // MIDIOUT (D103): the MIDI out row: likewise
  'canMeasureLoudness', 'songLoudness']); // LEVELS (D112): the Mac's core measures, its own dialog asks

/**
 * Link one stylesheet from the build's root under `attr` (once) and wait for it.
 * @param {string} href  relative to the build's root
 * @param {string} attr
 * @returns {Promise<boolean>}
 */
function linkCss(href, attr) {
  let link = document.head.querySelector(`link[${attr}]`);
  if (link && link.sheet) return Promise.resolve(true);
  if (!link) {
    link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL(href, APP_ROOT).href;
    link.setAttribute(attr, '');
    // before remote.css, so the remote's layout rules win ties (§4.13)
    const own = document.head.querySelector('link[data-rf-css]');
    if (own) own.before(link);
    else document.head.append(link);
  }
  return new Promise((res) => {
    link.addEventListener('load', () => res(true), { once: true });
    link.addEventListener('error', () => res(false), { once: true });
  });
}

/** Link every view stylesheet (in order) and wait for all of them. */
export function linkViewCss() {
  return Promise.all(VIEW_CSS.map(([href, attr]) => linkCss(href, attr))).then((r) => r.every(Boolean));
}

/**
 * A recording proxy (§4.4 spy test): reads of members the target lacks go into `seen` as `<name>.<member>`;
 * functions come back bound to the target (EventTarget methods need their own `this`).
 * @param {object} target
 * @param {string} name
 * @param {Set<string>} seen
 * @returns {object}
 */
export function spyOn(target, name, seen) {
  return new Proxy(target, {
    get(t, k) {
      if (typeof k !== 'string') return Reflect.get(t, k);
      if (!(k in t)) seen.add(`${name}.${k}`);
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

/**
 * Mount the v6 views in `els` over the remote objects.
 * @param {{perform:HTMLElement, edit:HTMLElement}} els  the two view hosts (index.html's #view-perform / #view-edit)
 * @param {object} o
 * @param {object} o.store RemoteStore
 * @param {object} o.controller RemoteController
 * @param {object} o.engine RemoteEngine
 * @param {() => ('control'|'trusted'|null)} o.tier
 * @param {(msg:string, kind?:string, opts?:object) => void} o.toast
 * @param {(what:string) => void} [o.needAccess] switch-on review B1: “Full access is needed to …” with an Ask button
 * @param {(opts?:object) => void} o.openSettings the remote's own Settings module (layout.js)
 * @param {(name:string) => void} [o.onView] Perform / Edit switched (layout.js follows)
 * @param {Set<string>|null} [o.spy]
 * @param {boolean} [o.phone] the phone layout (the chart's default place is the sidebar there)
 * @returns {Promise<object>} {perform, edit, chart, ctx, setView(name, opts), openBank(o), destroy()}
 */
export async function mountViews(els, o) {
  // views review N6: a stylesheet that did not load is a failed load (main.js reloads once, then says so), never a
  // silently unstyled stage
  if (!(await linkViewCss())) throw new Error('a view stylesheet did not load');
  const { store } = o;
  const spy = o.spy || null;
  const controller = spy ? spyOn(o.controller, 'controller', spy) : o.controller;
  const engine = spy ? spyOn(o.engine, 'engine', spy) : o.engine;
  let perform = null;
  let edit = null;
  let chart = null;
  const trusted = () => o.tier() === 'trusted';

  function applyView(name) {
    const v = name === 'edit' ? 'edit' : 'perform';
    els.perform.hidden = v !== 'perform';
    els.edit.hidden = v !== 'edit';
    document.body.dataset.view = v;
    o.onView?.(v);
  }
  /**
   * main.js setView over the remote: `settings.view` is this device's own (R13), so the switch is local. Edit is for a
   * trusted device (a control device reads the library from Perform, the sidebar and the chart: O2).
   */
  const need = (what) => (o.needAccess ? o.needAccess(what)
    : o.toast(`Full access is needed to ${what}.`, 'info'));
  function setView(name, opts = {}) {
    if (name === 'settings') return openSettings(opts);
    if (name !== 'perform' && name !== 'edit') return false;
    if (name === 'edit' && !trusted()) {
      need('edit');
      return false;
    }
    store.set('settings.view', name);
    applyView(name);
    if (name === 'edit' && opts && opts.block) {
      const { block, ...rest } = opts;
      edit?.editState?.select?.(block, rest);
    }
    return true;
  }
  function openSettings(opts = {}) {
    if (opts && opts.section === 'bank') return openBank({});
    o.openSettings(opts);
    return true;
  }
  function openBank(b = {}) {
    if (!perform || typeof perform.openBank !== 'function') return false;
    if (!trusted()) { // §3.4: the Song bank list is trusted-only (busv2-review B1 / Q2)
      need('use the Song bank');
      return false;
    }
    if (store.get().settings.view !== 'perform') setView('perform');
    if (!perform.bank?.isOpen) perform.openBank({ mode: b.mode, focus: !!b.focus }); // views review S3: once
    return true;
  }
  /** Views review S3: the Song bank closes when its module is left. */
  function closeBank() {
    if (perform?.bank?.isOpen) perform.bank.close();
  }

  const ctx = {
    store, controller, engine, midi: null, recorder: null, rig: null, isElectron: false,
    toast: (msg, kind, opts) => o.toast(msg, kind, opts),
    openSettings, closeSettings: () => {}, setView, openBank,
    quickButton: null,
    // R5: the Mac's Revert snapshot (remote-controller.js baseline); Edit's changed dots read the mounted Perform's
    getBaseline: () => {
      try {
        return perform?.savedSnapshot ?? null;
      } catch {
        return null;
      }
    },
    baseline: o.controller.baseline,
    // remote-views-skeptic S7, Ryan 2026-11-29: no CSV song lists from a remote until a batch import exists
    // (views/chart/import.js chartReview reads it); a chart file or pasted chart imports as before
    songListImport: false,
    // MENU900: the instrument chooser shows the Mac's favorites (settings.favoriteInstruments, mirrored) but a phone
    // does not star or unstar: the library's favorites change on the Mac only (the safer choice;
    // native/docs/lanes/MENU900-LANE.md)
    instrumentStars: false,
    // UI-1: Perform's Change / Choose open the instrument chooser over Perform; a device that may not edit goes the
    // old way (setView('edit') → need('edit')), so it hears why
    get canEdit() {
      return trusted();
    },
    // D52: the Charts & notes level writes the chart only: the importer's offers to copy tempo / key / time
    // signature to the song are for full access (views/chart/import.js chartReview reads it at each review)
    get chartOffers() {
      return o.tier() === 'trusted';
    },
    // CHECK (D111): the Mac looks (codes only come back); here only the harmless button works. Full access, as every act
    check: {
      open() {
        if (!trusted()) return void o.toast('Reading what isn’t right needs full access. Ask for it at the Mac.', 'warn');
        import('../../js/views/v6/check.js').then((m) => m.checkDialog(ctx, { phone: true, device: 'Mac',
          read: () => controller.checkSet(), fix: (id) => id === 'restart' && controller.restartAudio() }));
      },
    },
    // UI-11: a tap on the Notes module's text edits it; Control reads them only (D52: Charts & notes writes notes)
    get canEditNotes() {
      return o.tier() !== 'control';
    },
  };

  perform = mountPerformV6(els.perform, ctx);
  edit = mountEditV6(els.edit, ctx) || null;
  // a phone shows the chart as a module of its own (layout.js), i.e. in the sidebar: the v6 default (the stage,
  // UI6-U7b decision a) would put it where Play is. Only while this device never chose (a choice is kept).
  if (o.phone && !readStoredPrefs().placement) writeStoredPrefs({ placement: 'side' });
  // Chord charts on / off is this device's (chartView is device-local, R13): the chart follows it at once, as main.js
  // applyChartView does on the Mac (the remote mounts the chart itself rather than through the Mac's lazy stub)
  let chartOn = null;
  function applyChart(st) {
    const on = st.settings.chartView !== false;
    if (on === chartOn) return;
    chartOn = on;
    if (!on) {
      chart?.destroy();
      chart = null;
      return;
    }
    try {
      chart = mountChartV6(ctx, perform.chartMounts);
    } catch (err) {
      console.warn('[remote] the chart did not mount', err);
    }
  }
  applyChart(store.get());
  const offChart = store.subscribe((st) => applyChart(st));
  applyView(store.get().settings.view === 'edit' && trusted() ? 'edit' : 'perform');

  // §9 step 9: the Mac's output level in the remote's play bar (the Mac shows it in main.js's top bar, which the
  // remote does not mount): the same stereo meter over engine.analyserL/R, fed by meters.js
  const outMeter = meter({ engine, label: 'Mac output level', compact: true });
  return {
    ctx,
    outMeter,
    /** meters.js's hooks over the views' shared meter loop: what is on screen, and waking the sleeping ones. */
    meters: {
      visible() {
        const s = meterClockStats();
        return { level: s.level.visible > 0, meter: s.visible - s.level.visible > 0 };
      },
      wake: wakeMeters,
    },
    get perform() {
      return perform;
    },
    get edit() {
      return edit;
    },
    get chart() {
      return chart;
    },
    setView,
    openBank,
    closeBank,
    /**
     * The tier changed: a device below full access leaves Edit (it cannot write there). Views review B1: only a real
     * tier does; null (offline, reconnecting) is unknown and keeps the view.
     */
    onTier() {
      const t = o.tier();
      if ((t === 'control' || t === 'charts') && store.get().settings.view === 'edit') setView('perform');
    },
    destroy() {
      offChart();
      outMeter.destroy?.();
      chart?.destroy();
      edit?.destroy?.();
      perform?.destroy();
      chart = edit = perform = null;
    },
  };
}
