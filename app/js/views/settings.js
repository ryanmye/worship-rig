// Settings (SPEC §10 Settings, §13). mountSettings(el, ctx) → { destroy, open({section}), close() }.
// A modal panel over the current view. 2.0 (native DECISIONS "Settings page restructure"): one category at a time
// behind a sidebar tab list (SETTINGS_CATEGORIES; a horizontal strip when the dialog is narrow), rarely used rows
// under an "Advanced" disclosure at the end of their category. Everything persisted goes through
// ctx.store.set('settings.*') (the controller reacts: latency → engine.restart, output → setSinkId,
// mono → setMono, MIDI input → midi.select, 2.0 voices / buffer / voice limit → the bridge engine); transient
// actions (restart audio, MIDI learn, pads) go through ctx.controller.
// SETTINGS2 (2.2): a category can open a subpage in place of its content (settings-subpage.js: Settings › Plugins ›
// <plugin>, Settings › Mac › Phone remote); open({section: 'plugins/<id>'}) or open({section, page}) lands on one.
import { loadComponents, markDialog } from './_fallback-components.js';
import { LEARNABLE, SLOT_COUNT, MAX_SLOTS, slotGainIndex, formatValue, describe }
  from '../shared/params.js';
import { isCustomLearn, isLearnablePath, learnLabel, pluginControl, isPluginControl } from '../shared/learn.js';
import { noteName } from '../shared/music.js';
import { isWindows, os } from '../shared/platform.js';
import { pickableThemes, resolveThemeId, lightSiblings, byId as themeById, LIGHT_AUTO_KEY } from '../shared/themes.js';
import { latencyHint } from './components/latencyHint.js';
import { mountHotkeys, mountUpdates } from './settings-mac.js';
import { mountRemote, remoteSummary } from './settings-remote.js';
import { mountKeyboards } from './settings-keyboards.js';
import { clickSettingsOf } from '../shared/click-math.js';
import { midiListen } from '../midi.js'; // MIDIFB
import { pairLabel } from './edit/output-pick.js'; // OUT (D42)
import { mountGarageBandImport } from './settings-import.js';
import { mountDeleteSamples } from './settings-delete-samples.js'; // DELSOUNDS
import { createSubpages, SUBPAGE_FLAG } from './settings-subpage.js'; // SETTINGS2
import { mountMidiMonitor } from './midi-monitor.js'; // MIDIMON (D79)
import {
  POLYPHONY_CHOICES, BUFFER_FRAMES_CHOICES, VOICE_LIMIT_CHOICES, sound2Of, programChangeOf, songTapOf,
} from '../store.js';
import { searchBank } from '../shared/patch-packs.js';
import { surroundSwitch } from './surround-switch.js'; // SURROUND (D75)
import { userLibraries, USER_LIBRARY } from './components/instrument-catalog.js'; // MENU900
import { instrumentNames } from './v6/lib.js'; // UI-10: the Learn rows name the song's instruments

const C = await loadComponents();

// ---------------------------------------------------------------------------------------------------------------
// UI-10: the instrument levels are not here: learnName names them by place ("Instrument 1 level", with "(now Grand
// Piano)" in the table), as the strips are named by their instrument since D15. They were the classic fixed roles
// "Keys / Pad / Extra / Bass level".
export const LEARN_NAMES = Object.freeze({
  'drone.gain': 'Drone level',
  // UI-4 (was 'Space level'); polish-2B: the name Edit's Wheels & pedal uses (lib.TARGET_LABELS)
  'fx.reverb.returnGain': 'Room level',
  'master.volume': 'Master volume',
  nextSong: 'Next song',
  prevSong: 'Previous song',
  panic: 'Panic (all notes off)',
  fadeOutAll: 'Fade out all',
  swell: 'Swell',
  nextScene: 'Next snapshot', // v11-scenes; UI-3: Perform's word (the control ids stay)
  prevScene: 'Previous snapshot',
  go: 'Go (play the cued song)', // Lane S (D6)
  cueNext: 'Cue next song',
  cuePrev: 'Cue previous song',
});
/** Rows of the Learn table: params.LEARNABLE, plus 'swell' (the controller accepts it; see CONTRACT_CHANGES shell #4). */
export const LEARN_ROWS = Object.freeze([...LEARNABLE, ...(LEARNABLE.includes('swell') ? [] : ['swell'])]);

/**
 * UIC (UIA review O1): the Learn table's rows for a song with `slotCount` slots. LEARN_ROWS (the 1.x rows, so a
 * 4-slot song's table is unchanged), with 'slots.4.gain' … 'slots.<n-1>.gain' inserted after the Bass level so the
 * levels stay together. `mapped` (settings.midiLearn) adds the level of a slot past the song's count that already
 * has a mapping, so it can still be seen and cleared from a smaller song (mappings are per position and stay).
 * @param {number} [slotCount=SLOT_COUNT] the current song's slot count
 * @param {object} [mapped] settings.midiLearn
 * @returns {string[]}
 */
export function learnRowsFor(slotCount = SLOT_COUNT, mapped = {}) {
  const n = Number.isInteger(slotCount) ? Math.min(MAX_SLOTS, Math.max(SLOT_COUNT, slotCount)) : SLOT_COUNT;
  const extra = [];
  for (let i = SLOT_COUNT; i < MAX_SLOTS; i++) {
    const id = `slots.${i}.gain`;
    if (i < n || (mapped && mapped[id])) extra.push(id);
  }
  const at = LEARN_ROWS.indexOf(`slots.${SLOT_COUNT - 1}.gain`) + 1;
  return [...LEARN_ROWS.slice(0, at), ...extra, ...LEARN_ROWS.slice(at)];
}

/**
 * UIC: the Learn table's name for a control ('Instrument 1 level' … 'Instrument 16 level', 'Next song').
 * @param {string} id controlId
 * @param {(i:number) => string} [nowOf]  UI-10: the current song's instrument at place i ('' = none); given, a level
 *   row reads "Instrument 1 level (now Grand Piano)"
 * @returns {string}
 */
export function learnName(id, nowOf) {
  if (LEARN_NAMES[id]) return LEARN_NAMES[id];
  const i = slotGainIndex(id);
  if (i !== null) {
    const now = typeof nowOf === 'function' ? nowOf(i) : '';
    return `Instrument ${i + 1} level${now ? ` (now ${now})` : ''}`;
  }
  // PL7 skeptic S1: a plugin export by its raw parts (the plugin may be gone, so no manifest label)
  const pc = pluginControl(id);
  if (pc) return `Plugin ${pc.plugin}: ${pc.name}`;
  return isLearnablePath(id) ? learnLabel(id) : id; // 2.x step 5: a custom mapping ('Pad reverb send')
}

/**
 * 2.x step 5 (O-AW-ML): the custom mappings of settings.midiLearn (any continuous PARAMS path that is not a fixed
 * row), in mapping order. Settings lists them under the fixed rows, each with Remove.
 * @param {object} [mapped] settings.midiLearn
 * @returns {string[]}
 */
export function customLearnIds(mapped = {}) {
  // PL7 skeptic S1: plugin export mappings too, so one whose plugin is gone (or the developer switch off) can be seen
  // and removed here and in the v6 learned list, not only from Settings › Plugins
  return Object.keys(mapped || {}).filter((k) => isCustomLearn(k) || isPluginControl(k));
}
const LATENCY_OPTS = [
  { value: 'lowest', label: 'Lowest' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'safe', label: 'Safe' },
];
const VEL_OPTS = [
  { value: 'soft', label: 'Light', title: 'Soft playing still sounds full' },
  { value: 'normal', label: 'Normal', title: 'Volume follows how hard you play' },
  { value: 'hard', label: 'Heavy', title: 'You have to dig in for full volume' },
  { value: 'fixed', label: 'Fixed', title: 'Every note plays at the same volume' },
];
/** Plain-words explanation of each velocity setting (shown under the control). */
export const VEL_HINTS = Object.freeze({
  soft: 'Light: soft playing still sounds full — good for a light or unweighted keyboard.',
  normal: 'Normal: the harder you play, the louder it gets.',
  hard: 'Heavy: you have to play firmly for full volume — good for a heavy hand or a very sensitive keyboard.',
  fixed: 'Fixed: every note plays at the same volume, however hard you press.',
});
export const LEARN_MESSAGES = Object.freeze({
  'sustain-pedal-reserved': 'That’s the sustain pedal — it always sustains and can’t be mapped. Use another knob, fader, pedal or pad.',
  'perform-locked': 'Perform Lock is on. Unlock to learn MIDI.', // 2.x step 5 (O-AW-ML rule 6)
  'panic-control': 'That’s the PANIC control: it stays PANIC. Use another key, pad or pedal.', // PL7 skeptic S2
  'not-learnable': 'That can’t be moved by a knob. Pick a slider.',
});
export const GARAGEBAND_DOC = 'docs/garageband-import.md';
/**
 * The privacy policy on the project site (lane-privacy; docs/site/privacy.html). A plain target=_blank link: Electron's
 * setWindowOpenHandler and the native RigNavigationDelegate open http(s) in the system browser, Chrome opens a tab.
 */
export const PRIVACY_URL = 'https://ryanmye.github.io/worship-rig/privacy.html';

/**
 * 2.0 Settings categories, in sidebar order. `mac`: only in the Mac app (rig.isElectron; the native 2.0 app once it
 * has a Mac-only feature: lane N0 `macFeatures`; "PC" in the Windows app); in Chrome its Menu bar section (mini panel, low-resource) sits in
 * Look instead. `plugins`: only in the native Mac app (lane PL4; PLUGINS21: for everyone there since 2.1).
 */
export const SETTINGS_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'sound', label: 'Sound' }),
  Object.freeze({ id: 'keyboards', label: 'Keyboards & MIDI' }),
  Object.freeze({ id: 'samples', label: 'Sounds & Samples' }),
  Object.freeze({ id: 'look', label: 'Look' }),
  Object.freeze({ id: 'library', label: 'Library & Backup' }),
  Object.freeze({ id: 'mac', label: os('Mac'), mac: true }),
  // lane PL4: only where Swift injected window.rig.plugins (plugin-host/rig-plugins.js: every Mac launch since 2.1)
  Object.freeze({ id: 'plugins', label: 'Plugins', plugins: true }),
  Object.freeze({ id: 'about', label: 'About' }),
]);
/**
 * open({section}) names that are not a category id or a [data-section] of the page → the [data-section] they mean.
 * Callers keep their old names (main.js 'backups', perform.js 'pads', quickSheet 'appearance', scenes 'midi' are
 * data-sections already); these cover the rest of the 1.x vocabulary.
 */
export const SECTION_ALIASES = Object.freeze({
  theme: 'appearance', themes: 'appearance', light: 'appearance', chips: 'perform', 'perform-view': 'perform',
  backup: 'backups', import: 'backups', export: 'backups', restore: 'backups',
  output: 'audio', latency: 'audio', polyphony: 'voices', buffer: 'voices', voicelimit: 'voice-limit',
  dronefreeze: 'drone-freeze', 'freeze-drone': 'drone-freeze', audiounits: 'audio-units', au: 'audio-units',
  metronome: 'click', 'midi-clock': 'click', touch: 'midi', pedal: 'midi',
  'computer-keyboard': 'keyboard', 'midi-learn': 'learn', 'my-pads': 'pads', 'my-samples': 'samples',
  garageband: 'samples', menu: 'menubar', 'menu-bar': 'menubar', hotkeys: 'menubar', shortcuts: 'menubar',
  'low-resource': 'menubar', lowresource: 'menubar', login: 'menubar', 'mini-panel': 'menubar',
  update: 'updates', version: 'about', diag: 'diagnostics',
});
/** Last category a viewer picked (per browser profile and port, like the theme mirror). */
export const LAST_CATEGORY_KEY = 'worship-rig.settings.category';

/**
 * Settings › MIDI line while Web MIDI is not available (polish-2A, "## l3" UI follow-up). 'pending' is Chrome's
 * permission prompt (or a slow CoreMIDI) and attaches by itself, so it is info with no reload advice; 'denied' points
 * at the site settings; 'failed' keeps the unplug / replug advice.
 * @param {{reason?:string|null, pending?:boolean}} m  controller.status.midi
 * @param {boolean} [electron]
 * @returns {string}
 */
export function midiStatusText(m, electron = false, native = false) {
  const reason = m && (m.pending ? 'pending' : m.reason);
  // lane N0: the native app has no permission prompt (MIDI comes from CoreMIDI through the bridge)
  if (reason === 'pending' && native) {
    return 'MIDI is taking a while to start. The computer keys A–; play notes meanwhile.';
  }
  if (reason === 'pending') return 'MIDI starting… answer the browser’s permission prompt if it appears.';
  if (reason === 'denied') {
    // the app grants MIDI itself (main.js permission handler), so there is no site setting to point at there
    return electron ? 'MIDI access was denied.' : 'MIDI was blocked — allow it in the browser’s site settings.';
  }
  if (reason === 'unsupported') return 'This browser has no Web MIDI — use Chrome or the Worship Rig app.';
  if (reason) return 'MIDI could not start — unplug and replug the keyboard, then reload.';
  return 'MIDI starting…';
}
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|m4a|aac|aif|aiff|flac|webm)$/i;

/** "CC 20 · ch 1" / "Note C4 · any ch" / "—" */
export function mappingText(m, id) {
  if (!m) return '—';
  const what = Number.isInteger(m.cc) ? `CC ${m.cc}` : Number.isInteger(m.note) ? `Note ${noteName(m.note)}` : '?';
  const ch = m.channel === null || m.channel === undefined ? 'any ch' : `ch ${m.channel + 1}`;
  let extra = '';
  // 2.x step 5: a mapping's own range / direction (`id` given and a learnable path)
  if (id && isLearnablePath(id) && (Number.isFinite(m.min) || Number.isFinite(m.max))) {
    const e = describe(id);
    extra += ` · ${formatValue(id, m.min ?? e.min)}–${formatValue(id, m.max ?? e.max)}`;
  }
  if (id && m.invert === true) extra += ' · inverted';
  return `${what} · ${ch}${extra}`;
}

/** Pedal polarity from the first CC64 value after "press your pedal": < 64 on press → reversed. */
export function inferPedalInvert(firstValue) {
  return Number(firstValue) < 64;
}

/**
 * hardware-fixes: polarity from BOTH states of the pedal (the settled CC64 value while held down, then after letting
 * go). One value can't tell a reversed pedal from a keyboard that read the pedal's direction while it was held at
 * plug-in, or from a foot that let go early; the pair can: the states must fall on opposite sides of 64.
 * @param {number} down  CC64 value while pressed
 * @param {number} up    CC64 value after release
 * @returns {boolean|null} true = reversed, false = normal, null = the two states read the same (no verdict)
 */
export function inferPedalPolarity(down, up) {
  const d = Number(down) >= 64;
  const u = Number(up) >= 64;
  if (!Number.isFinite(Number(down)) || !Number.isFinite(Number(up)) || d === u) return null;
  return !d;
}

function h(tag, attrs = {}, ...children) {
  const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(tag) || [];
  const e = document.createElement(m[1] || 'div');
  for (const part of (m[2] || '').match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') e.classList.add(part.slice(1));
    else e.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') e.textContent = String(v);
    else if (k === 'class') e.classList.add(...String(v).split(/\s+/).filter(Boolean));
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k === 'on') for (const [t, fn] of Object.entries(v)) e.addEventListener(t, fn);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
const btn = (text, on, attrs = {}) => h('button.ed-btn', { type: 'button', ...attrs, on: { click: on } }, text);
const setText = (e, t) => {
  const s = String(t);
  if (e.textContent !== s) e.textContent = s;
};
function download(filename, text) {
  // lane N3 (B2): the native app saves through its own panel; a blob: <a download> could navigate its WKWebView
  const r = globalThis.rig;
  if (r && r.shell === 'native' && typeof r.saveText === 'function') return r.saveText(filename, text);
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: filename });
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// IndexedDB: remember the Chrome pad-folder handle (SPEC §7 "showDirectoryPicker handle in IndexedDB")
const IDB_NAME = 'worship-rig-ui';
function idb(mode, fn) {
  return new Promise((resolve) => {
    if (!globalThis.indexedDB) return resolve(null);
    let req;
    try {
      req = indexedDB.open(IDB_NAME, 1);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => req.result.createObjectStore('handles');
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction('handles', mode);
        const r = fn(tx.objectStore('handles'));
        tx.oncomplete = () => {
          db.close();
          resolve(r && 'result' in r ? r.result : null);
        };
        tx.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    };
  });
}
const saveHandle = (hd) => idb('readwrite', (s) => s.put(hd, 'padFolder'));
const loadHandle = () => idb('readonly', (s) => s.get('padFolder'));

async function listDirectory(handle, prefix = '', depth = 0, out = []) {
  for await (const entry of handle.values()) {
    if (entry.kind === 'file' && AUDIO_EXT.test(entry.name)) {
      const f = await entry.getFile();
      out.push({ name: entry.name, path: prefix + entry.name, file: f });
    } else if (entry.kind === 'directory' && depth < 2 && !entry.name.startsWith('.')) {
      await listDirectory(entry, `${prefix}${entry.name}/`, depth + 1, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
/**
 * @param {HTMLElement} el  mount point (#view-settings; hidden while closed)
 * @param {{store, controller, engine, midi?, recorder?, toast?, openSettings?, closeSettings?, setView?}} ctx
 * @returns {{destroy():void, open():void, close():void, isOpen:boolean}}
 */
export function mountSettings(el, ctx) {
  const { store, controller, engine, midi } = ctx;
  // UI-10: the current song's instrument at a place, for the Learn rows' "(now Grand Piano)"
  const instNames = instrumentNames(engine);
  const nowOf = (i) => {
    const slot = store.currentSong?.()?.patch?.slots?.[i];
    if (!slot) return '';
    instNames.refresh();
    return instNames.name(slot.instrument);
  };
  const learnNameNow = (id) => learnName(id, nowOf);
  const rig = globalThis.rig || null;
  const isElectron = !!(rig && rig.isElectron);
  // lane N0: the native 2.0 app (WKWebView, app/js/native-shell). isElectron keeps meaning the Electron process; the
  // Mac-app copy and gates read `isApp`, and each native feature is gated on its own window.rig member
  const nativeShell = !!(rig && rig.shell === 'native');
  const isApp = isElectron || nativeShell;
  const appName = nativeShell && rig.platform === 'ipados' ? 'iPad app' : os('Mac app');
  // the Mac category: Electron always; the native Mac app once a lane gives it a Mac-only feature (N7 menu bar and
  // login item, N8 global shortcuts, N9 update check). Until then its one row (Low-resource) stays in Look, as in
  // Chrome
  // remote lane (D45): the browser remote (rig.remote, Mac app only) is one too
  const hasRemote = !!(nativeShell && (rig.platform === 'macos' || rig.platform === 'windows') && rig.remote
    && typeof rig.remote.setEnabled === 'function');
  const macFeatures = isElectron || hasRemote || (nativeShell && rig.platform === 'macos'
    && ['setMenuBarMode', 'setLoginItem', 'setHotkeys', 'setUpdateCheck'].some((k) => typeof rig[k] === 'function'));
  // LaneR O1: menu-bar mode needs the shell's tray (Electron; native once N7 adds setMenuBarMode); Chrome has the mini
  // panel window instead. The native app without it shows neither
  const menuBarRows = !nativeShell || typeof rig.setMenuBarMode === 'function';
  const shellBackups = isElectron || (nativeShell && typeof rig.backupNow === 'function');
  const canPadFolder = isElectron || (nativeShell && typeof rig.choosePadFolder === 'function');
  const toast = (msg, kind = 'info', opts) => {
    if (typeof ctx.toast === 'function') ctx.toast(msg, kind, opts);
  };
  const cleanups = [];
  const listen = (target, type, fn, opts) => {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  };
  const comps = [];
  const settingBinds = []; // {key, apply(settings)}
  const S = () => store.get().settings;
  let isOpen = false;
  // UI v6 U6: the v6 Settings (views/v6/settings.js; D64: always): it restyles this DOM and adds the category
  // summaries, search and the MIDI Learn / Perform layout categories; null until it has loaded
  let v6 = null;
  let v6Loading = null;
  let destroyed = false;
  let pluginsView = null; // lane PL4: views/settings-plugins.js once the Plugins category was shown (showPlugins)
  let pluginsPeek = ''; // SETTINGS2: the Plugins summary from one list() when Settings opens, before showPlugins
  let pluginsLoading = null;
  let packsView = null; // PACKS (D100): views/settings-packs.js
  let packsLoading = null;
  let statsTimer = null;
  let prevFocus = null;

  // ---- generic setting controls
  function bindSetting(key, comp) {
    comp.el.dataset.bind = `settings.${key}`;
    comps.push(comp);
    const apply = (s) => comp.set(s[key]);
    settingBinds.push({ key, apply });
    apply(S());
    return comp;
  }
  const seg = (key, options, label) => bindSetting(key, C.segmented({ label, options, onChange: (v) => store.set(`settings.${key}`, v) }));
  const tog = (key, label) => bindSetting(key, C.toggle({ label, onChange: (v) => store.set(`settings.${key}`, !!v) }));
  // H-v2 two-chip Perform strips: settings.performChips 4 | 2 (unknown settings are kept by the store; unset = 4)
  const performChips = C.segmented({
    label: 'Chips per sound',
    options: [
      { value: 4, label: '4 chips' },
      { value: 2, label: '2 chips' },
    ],
    onChange: (v) => store.set('settings.performChips', v === 2 ? 2 : 4),
  });
  performChips.el.dataset.bind = 'settings.performChips';
  performChips.el.dataset.testid = 'setting-perform-chips';
  comps.push(performChips);
  settingBinds.push({ key: 'performChips', apply: (s) => performChips.set(s.performChips === 2 ? 2 : 4) });
  performChips.set(S().performChips === 2 ? 2 : 4);
  const row = (label, control, hint) =>
    h('div.st-row', {}, h('div.st-label', {}, h('span', { text: label }), hint ? h('span.st-hint', { text: hint }) : null), h('div.st-control', {}, control));

  // ---- skeleton
  const titleId = `st-title-${Math.random().toString(36).slice(2, 8)}`;
  // User-initiated close goes through ctx.closeSettings (main.js keeps its own open flag and calls our close());
  // close() itself never calls back into ctx, so there is no recursion.
  const requestClose = () => {
    if (typeof ctx.closeSettings === 'function') {
      try {
        ctx.closeSettings();
      } catch (err) {
        console.warn('[settings] closeSettings failed', err);
      }
    }
    if (isOpen) close();
  };
  const closeBtn = btn('Close', requestClose, { class: 'st-close', 'aria-label': 'Close settings' });
  // 2.0 restructure: a tab list (role=tablist, roving tabindex, arrows move and select) and one tabpanel per category
  // inside the scrolling .st-body; only the selected panel is shown
  // lane PL4: Settings › Plugins exists only while Swift gave the page rig.plugins (PLUGINS21: the Mac app, for
  // everyone). Elsewhere: no category, no DOM, and views/settings-plugins.js is never requested
  const hasPlugins = !!(nativeShell && (rig.platform === 'macos' || rig.platform === 'windows') && rig.plugins
    && typeof rig.plugins.list === 'function');
  const cats = SETTINGS_CATEGORIES.filter((c) => (!c.mac || macFeatures) && (!c.plugins || hasPlugins));
  const uid = titleId.slice(9);
  const nav = h('div.st-nav', { role: 'tablist', 'aria-label': 'Settings categories', 'aria-orientation': 'vertical',
    'data-testid': 'settings-nav' });
  const body = h('div.st-body');
  const tabs = new Map(); // category id → tab button
  const panels = new Map(); // category id → tabpanel
  const advs = new Map(); // category id → its "Advanced" <details>
  for (const c of cats) {
    const tab = h('button.st-tab', {
      type: 'button', role: 'tab', id: `st-tab-${c.id}-${uid}`, 'aria-selected': 'false',
      'aria-controls': `st-panel-${c.id}-${uid}`, tabindex: -1, 'data-cat': c.id, 'data-testid': `settings-tab-${c.id}`,
      on: { click: () => showCategory(c.id, { remember: true }) },
    }, c.label);
    const panel = h('div.st-panel', { role: 'tabpanel', id: `st-panel-${c.id}-${uid}`, 'aria-labelledby': tab.id,
      'data-cat': c.id, 'data-testid': `settings-panel-${c.id}`, hidden: true });
    tabs.set(c.id, tab);
    panels.set(c.id, panel);
    nav.append(tab);
    body.append(panel);
  }
  /** Append to a category's panel, before its Advanced disclosure (which stays last). */
  const place = (cat, ...nodes) => {
    const panel = panels.get(cat);
    const adv = advs.get(cat) || null;
    for (const n of nodes.flat()) if (n) panel.insertBefore(n, adv);
  };
  /**
   * Rows that are rarely changed go in one "Advanced" disclosure at the end of their category (closed at mount; it
   * stays as the viewer left it, and a deep link into it opens it).
   */
  const advanced = (cat, ...nodes) => {
    let d = advs.get(cat);
    if (!d) {
      d = h('details.st-adv', { 'data-adv': cat, 'data-testid': `settings-advanced-${cat}` },
        h('summary.st-adv-sum', { text: 'Advanced' }), h('div.st-adv-body'));
      advs.set(cat, d);
      panels.get(cat).append(d);
    }
    d.lastElementChild.append(...nodes.flat().filter(Boolean));
  };
  // SETTINGS2: subpages (one level, one at a time), shared by the categories
  const subs = createSubpages({
    h, btn, panels, isOpen: () => isOpen, current: () => current,
    labelOf: (cat) => (cats.find((c) => c.id === cat) || {}).label || tabs.get(cat)?.firstChild?.textContent || cat,
    onChange: () => v6?.refresh?.(),
  });
  cleanups.push(() => subs.destroy());
  /** SETTINGS2: a row that opens a subpage: its name, its one-line state, › (the look of a plugin's row). */
  const subLink = (cat, key, label, sum, testid) => h('button.st-sub-link', { type: 'button', 'data-testid': testid,
    on: { click: (e) => subs.open(cat, key, { from: e.currentTarget }) } },
  h('span.st-sub-name', { text: label }), sum, h('span.st-sub-chev', { 'aria-hidden': 'true', text: '›' }));
  const dialog = h('div.st-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: -1 },
    h('header.st-head', {}, h('h1.st-title', { id: titleId, text: 'Settings' }), closeBtn),
    h('div.st-main', {}, nav, body),
  );
  const backdrop = h('div.st-backdrop', { 'aria-hidden': 'true' });
  el.classList.add('st-host');
  /** What Tab goes round in `box` (Settings, or a dialog open over it), in order. */
  const tabStops = (box) => [...box.querySelectorAll('button:not([disabled]),select:not([disabled]),textarea:not('
    + '[disabled]),input:not([disabled]):not([type=hidden]),[tabindex="0"]')].filter((x) => x.offsetParent !== null);
  // REAL22: WebKit's Tab skips buttons (macOS "Keyboard navigation" is off by default), so in the Mac app it never
  // stood on the last button, where the Tab rule below turns it round: it went on into Perform, behind Settings. A
  // stop before and after the dialog, never drawn, sends it back in
  const fence = (end) => h('div.st-fence', { tabindex: 0, on: { focus: () => {
    const over = [...dialog.querySelectorAll('[role="dialog"]')].find((x) => x.offsetParent !== null);
    const f = tabStops(over || dialog);
    (f[end ? 0 : f.length - 1] || dialog).focus();
  } } });
  el.replaceChildren(backdrop, fence(false), dialog, fence(true));
  el.hidden = true;
  el.__rigCtx = ctx;
  listen(backdrop, 'click', requestClose);
  // Esc closes wherever focus is (it may have fallen to <body>); preventDefault keeps the controller from
  // treating it as Panic. main.js has its own capture listener; whichever runs first closes, the other no-ops.
  listen(window, 'keydown', (e) => {
    // v11-electron: while a global shortcut is being recorded, Esc cancels the recording (settings-mac.js);
    // v11-importer: while the GarageBand import dialog is open, Esc closes that dialog only (settings-import.js)
    const html = document.documentElement;
    if (!isOpen || e.key !== 'Escape' || html.hasAttribute('data-hotkey-capture')) return;
    if (html.hasAttribute('data-gb-import')) return;
    if (html.hasAttribute('data-settings-search')) return; // UI v6 U6: Esc clears the search box first
    if (html.hasAttribute(SUBPAGE_FLAG)) return; // SETTINGS2: Esc goes back one level (subs.escape, below)
    e.preventDefault();
    requestClose();
  }, true);
  // SETTINGS2: on a subpage, Esc is Back (after the listener above, which stands down on the flag)
  listen(window, 'keydown', (e) => subs.escape(e), true);
  listen(el, 'keydown', (e) => {
    if (e.key === 'Tab') {
      const f = tabStops(dialog);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  // =============================================================================================================
  // Audio
  // =============================================================================================================
  const latencyInfo = h('span.st-status');
  // hardware-fixes: > 60 ms output latency (Bluetooth) gets a one-line hint, dismissed per output device name
  const latencyWarn = latencyHint({ className: 'st-latency-warn', testid: 'settings-latency-hint' });
  cleanups.push(() => latencyWarn.destroy());
  settingBinds.push({ key: 'outputDeviceId', apply: (st) => latencyWarn.set({ deviceId: st.outputDeviceId }) });
  const outputSelect = h('select.ed-select.st-output', { 'aria-label': 'Audio output' });
  const outputNote = h('p.st-hint');
  const labelsBtn = btn('Show device names', askLabels, { hidden: true, class: 'st-labels' });
  outputSelect.dataset.bind = 'settings.outputDeviceId';
  listen(outputSelect, 'change', () => store.set('settings.outputDeviceId', outputSelect.value || 'default'));
  settingBinds.push({ key: 'outputDeviceId', apply: (s) => populateOutputs(s.outputDeviceId, false) });
  let outputs = [];

  async function enumerateOutputs() {
    const md = navigator.mediaDevices;
    if (!md || typeof md.enumerateDevices !== 'function') return null;
    try {
      return (await md.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
    } catch (err) {
      console.warn('[settings] enumerateDevices failed', err);
      return null;
    }
  }
  async function refreshOutputs() {
    const list = await enumerateOutputs();
    outputs = list || [];
    populateOutputs(S().outputDeviceId, list === null);
  }
  function populateOutputs(selected, unsupported) {
    const opts = [h('option', { value: 'default', text: 'System default' })];
    let n = 0;
    let unlabeled = false;
    for (const d of outputs) {
      if (d.deviceId === 'default' || d.deviceId === 'communications' || !d.deviceId) continue;
      n += 1;
      if (!d.label) unlabeled = true;
      opts.push(h('option', { value: d.deviceId, text: d.label || `Output ${n} (${d.deviceId.slice(0, 8)}…)` }));
    }
    const sel = selected || 'default';
    if (sel !== 'default' && !outputs.some((d) => d.deviceId === sel)) opts.push(h('option', { value: sel, text: `Not connected (${sel.slice(0, 8)}…)` }));
    outputSelect.replaceChildren(...opts);
    outputSelect.value = sel;
    labelsBtn.hidden = !unlabeled;
    const canSink = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
    setText(
      outputNote,
      unsupported
        ? 'This browser cannot list audio outputs; audio uses the system default.'
        : canSink
          ? unlabeled
            ? 'Device names are hidden until you allow it (nothing is recorded).'
            : ''
          : 'Switching output restarts audio in this browser.',
    );
    outputNote.hidden = !outputNote.textContent; // an empty line would still take a row gap
  }
  async function askLabels() {
    // Chrome only reveals output labels after a media permission; open and immediately stop a stream.
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const t of stream.getTracks()) t.stop();
    } catch (err) {
      console.warn('[settings] device labels', err);
      toast('Device names stay hidden unless you allow the browser to show them.', 'warn');
    }
    refreshOutputs();
  }
  if (navigator.mediaDevices) listen(navigator.mediaDevices, 'devicechange', () => isOpen && refreshOutputs());

  const restartBtn = btn('Restart audio', async () => {
    restartBtn.disabled = true;
    try {
      const ok = await controller.restartAudio();
      toast(ok ? 'Audio restarted' : 'Audio restart failed', ok ? 'info' : 'error');
    } finally {
      restartBtn.disabled = false;
    }
  }, { class: 'st-restart' });
  // lowres2-scope (Ryan 2026-09-30): audio sleep only runs inside low-resource mode, so the "Sleep audio after" row is
  // gone; settings.audioSleepSec (absent = 30 s) stays in the store as the low-resource idle window, with no UI.
  const asleepNote = h('p.st-hint', { hidden: true, text: 'Audio asleep — play a note or press a key to wake' });

  // v11-metronome: where the click plays and whether recordings keep it (settings.click; the level, count-in and time
  // signature live in Edit › Song, by the tempo). Outputs 3–4 = "click in the in-ears only" on a 4+ output
  // interface.
  const clickOut = C.segmented({
    label: 'Click output',
    options: [{ value: 'main', label: 'With the music' }, { value: 'aux', label: 'Outputs 3–4' }],
    onChange: (v) => store.setClick({ output: v === 'aux' ? 'aux' : null }),
  });
  clickOut.el.dataset.bind = 'settings.click.output';
  clickOut.el.dataset.testid = 'setting-click-output';
  comps.push(clickOut);
  const clickOutHint = h('p.st-hint.st-click-hint', { 'data-testid': 'setting-click-output-hint' });
  const clickRec = C.toggle({ label: 'Record', onChange: (v) => store.setClick({ record: v ? true : null }) });
  clickRec.el.dataset.bind = 'settings.click.record';
  clickRec.el.dataset.testid = 'setting-click-record';
  comps.push(clickRec);
  function renderClickSettings(s = S()) {
    const c = clickSettingsOf(s);
    clickOut.set(c.output);
    clickRec.set(c.record);
    const o = (typeof controller.clickOutputs === 'function' && controller.clickOutputs())
      || { aux: false, channels: 2 };
    clickOut.setDisabled(!o.aux && c.output !== 'aux', 'aux');
    const used = controller.status?.click?.output;
    clickOutHint.textContent = o.aux
      ? `This output has ${o.channels} channels: Outputs 3–4 sends the click there only, the music stays on 1–2.`
      : c.output === 'aux' && used !== 'aux'
        ? 'This output has no outputs 3–4, so the click plays with the music for now.'
        : 'Outputs 3–4 (click in the in-ears only) needs an audio interface with 4 or more outputs.';
  }
  settingBinds.push({ key: 'click', apply: renderClickSettings });
  settingBinds.push({ key: 'outputDeviceId', apply: () => renderClickSettings() });

  // ---- OUT (D42): output pairs, native only (controller.outputRouting().available; the Chrome version shows none of
  // this): the click picks any pair of the interface (a select in place of the 2-way switch), and this interface's
  // pairs can be named ("Out 3–4: Pads to FOH"; settings.outputNames, kept per interface on this machine)
  const clickPairSel = h('select.ed-select.st-click-pair', { 'aria-label': 'Click output', hidden: true,
    'data-testid': 'setting-click-pair' });
  listen(clickPairSel, 'change', () => {
    const v = Number(clickPairSel.value);
    store.setClick({ output: v === 2 ? 'aux' : v > 2 ? v : null });
  });
  const pairNames = h('div.st-pair-names', { 'data-testid': 'setting-output-names' });
  let pairNamesKey = '';
  const pairGlue = new Map(); // OUTCOMP (D101): pair → its switch
  const routingNow = () => (typeof controller.outputRouting === 'function' && controller.outputRouting())
    || { available: false, pairs: 1, names: {}, deviceId: 'default' };
  // out-skeptic (ui-v6-edit flag-off purity): the OUT rows join the DOM only once the engine has output pairs, so
  // the Chrome version's Settings DOM is exactly today's (they were built hidden before)
  function placeOutputs() {
    if (!pairNamesRow.isConnected && outputNote.parentNode) outputNote.after(pairNamesRow);
    if (!clickPairSel.isConnected && clickOut.el.parentNode) {
      const wrap = h('div.st-inline', {});
      clickOut.el.replaceWith(wrap);
      wrap.append(clickOut.el, clickPairSel);
    }
  }
  function renderOutputs() {
    const r = routingNow();
    const on = !!r.available;
    if (on) placeOutputs();
    clickPairSel.hidden = !on;
    clickOut.el.hidden = on;
    if (on) {
      const c = clickSettingsOf(S());
      const want = c.output === 'aux' ? 2 : Number.isInteger(c.output) ? c.output : 1;
      const n = Math.min(8, Math.max(2, r.pairs, want));
      const opts = [];
      for (let p = 1; p <= n; p++) {
        const label = p === 1 ? 'With the music'
          : pairLabel(p, r.names) + (p <= r.pairs ? '' : ' (not on this output)');
        opts.push(h('option', { value: String(p), text: label }));
      }
      clickPairSel.replaceChildren(...opts);
      clickPairSel.value = String(want);
      if (want > 1) {
        clickOutHint.textContent = want <= r.pairs
          ? `The click plays on ${pairLabel(want, r.names)} only; each sound stays on its own output.`
          : `This output has no ${pairLabel(want)}, so the click plays with the music for now.`;
      }
    }
    pairNamesRow.hidden = !on || r.pairs < 2;
    const key = `${r.deviceId}|${r.pairs}|${!!r.compOff}`;
    if (!on || key === pairNamesKey) {
      for (const inp of pairNames.querySelectorAll('input')) {
        if (inp !== document.activeElement) inp.value = r.names[inp.dataset.pair] || '';
      }
      for (const [p, t] of pairGlue) t.set(!r.compOff?.includes(p));
      return;
    }
    pairNamesKey = key;
    for (const t of pairGlue.values()) t.destroy?.();
    pairGlue.clear();
    const rows = [];
    for (let p = 2; p <= r.pairs; p++) {
      const inp = h('input.ed-input.st-pair-name', { type: 'text', maxlength: '40', placeholder: 'Name (optional)',
        'aria-label': `${pairLabel(p)} name`, dataset: { pair: String(p) }, value: r.names[String(p)] || '' });
      listen(inp, 'change', () => store.setOutputName(r.deviceId, p, inp.value));
      const line = h('div.st-pair-row', {}, h('label.st-pair-label', {}, h('span.st-pair-lbl', { text: pairLabel(p) }), inp));
      if (r.compOff) { // OUTCOMP (D101)
        const t = C.toggle({ label: 'Glue', value: !r.compOff.includes(p),
          onChange: (v) => store.setOutputComp(r.deviceId, p, !!v) });
        t.el.dataset.testid = `setting-output-glue-${p}`;
        t.el.setAttribute('aria-label', `Glue on ${pairLabel(p)}`);
        pairGlue.set(p, t);
        line.append(t.el);
      }
      rows.push(line);
    }
    pairNames.replaceChildren(...rows);
  }
  const pairNamesRow = row('Output names', pairNames,
    'Name this interface’s outputs, e.g. “Pads to FOH”. Glue is the compressor a song can have (Edit › Master): switch it '
    + 'off where the desk has its own. Both stay with this interface.');
  pairNamesRow.hidden = true;
  listen(controller, 'output-routing', () => renderOutputs());
  settingBinds.push({ key: 'click', apply: () => renderOutputs() });
  settingBinds.push({ key: 'outputNames', apply: () => renderOutputs() });
  settingBinds.push({ key: 'outputComp', apply: () => renderOutputs() });

  // ---- 2.0 Sound (native DECISIONS D1, D2, D4): voices per sound, buffer size, total voice limit. Always stored; the
  // controller sends them to the 2.0 engine (status.audioConfig.native) and the web engine ignores them, so there a
  // one-line note says so. The granted buffer and Auto's number come back through controller.status.audioConfig.
  const sound2Seg = (key, values, label, testid, name = String) => {
    const c = C.segmented({ label, options: values.map((v) => ({ value: v, label: name(v) })),
      onChange: (v) => store.set(`settings.${key}`, v) });
    c.el.dataset.bind = `settings.${key}`;
    c.el.dataset.testid = testid;
    comps.push(c);
    const apply = (s) => c.set(sound2Of(s)[key]);
    settingBinds.push({ key, apply });
    apply(S());
    return c;
  };
  const polySeg = sound2Seg('polyphony', POLYPHONY_CHOICES, 'Voices per sound', 'setting-polyphony');
  const bufSeg = sound2Seg('bufferFrames', BUFFER_FRAMES_CHOICES, 'Buffer size', 'setting-buffer-frames');
  const limitSeg = sound2Seg('voiceLimit', VOICE_LIMIT_CHOICES, 'Total voice limit', 'setting-voice-limit',
    (v) => (v === 'auto' ? 'Auto' : v === 'off' ? 'Off' : String(v)));
  const engineNote = h('p.st-hint.st-engine-note', { 'data-testid': 'settings-engine-note', hidden: true,
    text: 'Voices, buffer size and the voice limit apply with the 2.0 engine.' });
  const bufInfo = h('span.st-status.st-buffer-info', { 'data-testid': 'setting-buffer-granted' });
  const limitInfo = h('span.st-status.st-limit-info', { 'data-testid': 'setting-voice-limit-effective' });
  // UIB (native DECISIONS D5): settings.droneFreeze, absent = on (1.x: in low-resource mode the drone plays a short
  // frozen loop instead of the live synth). The controller sends it to the 2.0 engine only; the web engine always
  // freezes in low-resource mode, so there the row says it applies with the 2.0 engine.
  const freezeTog = C.toggle({ label: 'Freeze', onChange: (v) => store.set('settings.droneFreeze', !!v) });
  freezeTog.el.dataset.bind = 'settings.droneFreeze';
  freezeTog.el.dataset.testid = 'setting-drone-freeze';
  comps.push(freezeTog);
  const applyFreeze = (st) => freezeTog.set(st.droneFreeze !== false);
  settingBinds.push({ key: 'droneFreeze', apply: applyFreeze });
  applyFreeze(S());
  const freezeInfo = h('span.st-status.st-freeze-info', { 'data-testid': 'setting-drone-freeze-note',
    text: 'With the 2.0 engine' });
  /** @param {object} st controller.status */
  function renderSound2(st = controller.status || {}) {
    const a = st.audioConfig || {};
    const native = !!a.native;
    engineNote.hidden = native;
    const want = sound2Of(S());
    const got = native && Number.isFinite(a.bufferFrames) ? a.bufferFrames : null;
    // Settings review item 4 (UIB): the rate comes with the engine's report (controller.status), not engine.ctx
    const rate = Number(a.sampleRate) || 48000;
    const ms = Number(st.latencyMs) || 0;
    // D2: the OS may round the request (iPad), so the line shows what the device actually runs at
    setText(bufInfo, got === null ? ''
      : `${got === want.bufferFrames ? '' : `Device gave ${got}. `}${(got / rate * 1000).toFixed(1)} ms per buffer`
        + `${ms ? ` · ${Math.round(ms)} ms to the speakers` : ''}`);
    const eff = native && Number.isFinite(a.voiceLimitEffective) ? a.voiceLimitEffective : null;
    setText(limitInfo, eff === null || want.voiceLimit !== 'auto' ? '' : eff === 0 ? 'Auto: no limit here'
      : `Auto: ${eff} voices on this device`);
    freezeInfo.hidden = native;
  }
  for (const key of ['bufferFrames', 'voiceLimit']) settingBinds.push({ key, apply: () => renderSound2() });

  // SURROUND (2.5, D75): where a plugin's music sits; for the output in use, so the row stands under Output. The row is
  // there only while the engine can (the Mac)
  const surroundRowHost = h('div.st-surround-host');
  const surround = surroundSwitch(controller, { onState: (st) => { surroundRowHost.hidden = !st.available; } });
  comps.push(surround);
  const surroundRow = row('Surround', surround.el, 'Where the music that a plugin plays sits. Kept for each audio output.');
  surroundRow.dataset.section = 'surround';
  surroundRowHost.append(surroundRow);

  // STEMS (2.6, D78): there only while the engine can (the native core)
  const partsTog = tog('recordParts', 'Separate files');
  partsTog.el.dataset.testid = 'setting-record-parts';
  const recordSection = h('section.st-section', { 'aria-label': 'Recording', 'data-section': 'recording' },
    h('h2.st-h2', { text: 'Recording' }),
    row('Each part in its own file', partsTog.el, 'A folder with the mix, each sound and the drone, taken after its own '
      + 'fader and before the master. Room and Echo share one Effects file. About 1.4 GB an hour for each part.'));
  const renderRecording = () => {
    recordSection.hidden = !(typeof controller.canRecordParts === 'function' && controller.canRecordParts());
  };
  renderRecording();
  listen(controller, 'status', renderRecording);

  place('sound',
    h('section.st-section', { 'aria-label': 'Audio', 'data-section': 'audio' },
      h('h2.st-h2', { text: 'Audio' }),
      row('Output', h('div.st-inline', {}, outputSelect, labelsBtn), null),
      outputNote,
      surroundRowHost,
      row('Latency', h('div.st-inline', {}, seg('latency', LATENCY_OPTS, 'Latency').el, latencyInfo),
        'Lower is snappier. Raise it if you hear crackles.'),
      latencyWarn.el,
      row('Audio engine', restartBtn, 'If sound stops, or after plugging in new audio gear.'),
      asleepNote,
    ),
    h('section.st-section.st-voices', { 'aria-label': 'Voices and buffer', 'data-section': 'voices' },
      h('h2.st-h2', { text: 'Voices and buffer' }),
      engineNote,
      row('Voices per sound', polySeg.el, 'Notes one sound can hold at once.'),
      row('Buffer size', h('div.st-inline', {}, bufSeg.el, bufInfo), 'Frames. Smaller is snappier, larger is safer.'),
    ),
    h('section.st-section', { 'aria-label': 'Click', 'data-section': 'click' },
      h('h2.st-h2', { text: 'Click' }),
      row('Click output', clickOut.el, null),
      clickOutHint,
    ),
    recordSection,
  );
  const limitRow = row('Total voice limit', h('div.st-inline', {}, limitSeg.el, limitInfo),
    'All sounds together, so the audio never falls behind. Auto suits this device.');
  // review: open({section:'voice-limit'}) lands on this row (and opens Advanced), not on Voices and buffer
  limitRow.dataset.section = 'voice-limit';
  const freezeRow = row('Freeze drone to save CPU', h('div.st-inline', {}, freezeTog.el, freezeInfo),
    'In low-resource mode the drone plays a short recorded loop instead of the live synth. Off: always live.');
  freezeRow.dataset.section = 'drone-freeze';
  // AUHOST (2.7, D90): Audio Unit instruments, on the Mac only; off until it is turned on
  const auTog = window.rig && window.rig.audioUnits ? tog('audioUnits', 'Audio Units') : null;
  const auRow = !auTog ? null : row('Audio Units (beta)', auTog.el,
    'Play the Audio Unit instruments on this Mac: they are in Change instrument, under Audio Units. Each runs apart from '
    + 'Worship Rig, so if one stops, the rest plays on.');
  if (auRow) {
    auTog.el.dataset.testid = 'setting-audio-units';
    auRow.dataset.section = 'audio-units';
  }
  advanced('sound',
    auRow,
    row('Mono output', tog('monoOutput', 'Mono').el, 'For a single speaker or a mono PA feed.'),
    limitRow,
    freezeRow,
    row('Record the click', clickRec.el, 'Off: recordings have the music only.'),
  );

  // =============================================================================================================
  // MIDI
  // =============================================================================================================
  const midiStatus = h('span.st-status');
  const midiSelect = h('select.ed-select.st-midi-input', { 'aria-label': 'MIDI input' });
  midiSelect.dataset.bind = 'settings.midiInputId';
  listen(midiSelect, 'change', () => store.set('settings.midiInputId', midiSelect.value || 'first'));
  function populateMidi() {
    const sel = S().midiInputId || 'first';
    const inputs = midi ? midi.inputs : [];
    const opts = [h('option', { value: 'first', text: 'First keyboard (automatic)' }), h('option', { value: 'all', text: 'All inputs' })];
    for (const i of inputs) opts.push(h('option', { value: i.id, text: `${i.name}${i.virtual ? ' (virtual)' : ''}${i.state === 'disconnected' ? ' — unplugged' : i.busy ? ' — in use by another program' : ''}` }));
    if (sel !== 'first' && sel !== 'all' && !inputs.some((i) => i.id === sel)) opts.push(h('option', { value: sel, text: 'Saved keyboard (not connected)' }));
    midiSelect.replaceChildren(...opts);
    midiSelect.value = sel;
  }
  settingBinds.push({ key: 'midiInputId', apply: populateMidi });
  listen(midi, 'devices', populateMidi);

  // v11-metronome: MIDI clock out (off by default): 24 ppq clock + Start / Stop while Perform's Click runs
  const clockSelect = h('select.ed-select.st-midi-clock', {
    'aria-label': 'MIDI clock out', 'data-testid': 'setting-midi-clock',
  });
  clockSelect.dataset.bind = 'settings.midiClockOut';
  listen(clockSelect, 'change', () => store.set('settings.midiClockOut', clockSelect.value || null));
  function populateClock() {
    const sel = S().midiClockOut || '';
    const outs = typeof controller.midiOutputs === 'function' ? controller.midiOutputs() : [];
    const opts = [h('option', { value: '', text: 'Off' })];
    for (const o of outs) {
      opts.push(h('option', { value: o.name, text: `${o.name}${o.state === 'disconnected' ? ' — unplugged' : ''}` }));
    }
    if (sel && !outs.some((o) => o.name === sel)) {
      opts.push(h('option', { value: sel, text: `${sel} (not connected)` }));
    }
    clockSelect.replaceChildren(...opts);
    clockSelect.value = sel;
  }
  settingBinds.push({ key: 'midiClockOut', apply: populateClock });
  listen(midi, 'devices', populateClock);

  // pedal polarity detector. hardware-fixes (hardware pass: the one-value test depended on the pedal's state when the
  // keyboard was plugged in): press → settle → release → settle, and the verdict comes from the pair
  const pedalBox = h('div.st-pedal', { 'aria-live': 'polite' });
  const PEDAL_SETTLE_MS = 300; // a half-pedal / continuous pedal sends a run of values; take the one it rests on
  const PEDAL_WAIT_MS = 15000;
  let pedalListener = null;
  let pedalTimer = null;
  let pedalSettle = null;
  function stopPedalTest() {
    if (pedalListener && midi) midi.removeEventListener('cc', pedalListener);
    pedalListener = null;
    clearTimeout(pedalTimer);
    clearTimeout(pedalSettle);
    pedalTimer = null;
    pedalSettle = null;
  }
  /** Replace the pedal box content without dropping keyboard focus to <body>. */
  function pedalShow(...kids) {
    const hadFocus = pedalBox.contains(document.activeElement);
    pedalBox.replaceChildren(...kids.filter(Boolean));
    if (hadFocus) pedalBox.querySelector('button')?.focus();
  }
  // hardware pass (local, 2026-09-29): many keyboards read the pedal's direction when they power up or the pedal is
  // plugged in, so a pedal held down then reads backwards; the test says so before and after
  const PEDAL_TIP = 'Plug in the pedal and the keyboard with your foot off the pedal (pedal UP): many keyboards read '
    + 'its direction then.';
  const PEDAL_NONE = 'No pedal message received. Is the pedal in the keyboard’s SUSTAIN jack and the keyboard selected above?';
  function pedalIdle(msg) {
    pedalShow(btn('Test my pedal', startPedalTest, { class: 'st-pedal-test' }), h('span.st-hint', { text: msg || PEDAL_TIP }));
  }
  function pedalCancelBtn() {
    return btn('Cancel', () => {
      stopPedalTest();
      pedalIdle();
    });
  }
  /**
   * One step of the test: show `prompt`, then call done(value, tapped) with the CC64 value the pedal settles on (no
   * CC64 for PEDAL_SETTLE_MS). `differentFrom`: ignore values on the same side of 64 as this one (a release step
   * waits for the pedal to actually come up). `tapped`: the pedal went down and up again within the step (a switch
   * pedal's 0/127 flipped once, or any pedal crossed 64 twice). Times out to the "no pedal message" line.
   */
  function pedalStep(step, prompt, differentFrom, done) {
    stopPedalTest();
    pedalShow(h('strong.st-pedal-prompt', { dataset: { step }, text: prompt }), pedalCancelBtn());
    let last = null;
    let flips = 0;
    let extremesOnly = true;
    pedalListener = (e) => {
      const d = e.detail || {};
      if (d.cc !== 64) return;
      const v = Number(d.value);
      if (differentFrom !== null && last === null && (v >= 64) === (differentFrom >= 64)) return;
      if (last !== null && (v >= 64) !== (last >= 64)) flips += 1;
      if (v > 1 && v < 126) extremesOnly = false;
      last = v;
      clearTimeout(pedalSettle);
      pedalSettle = setTimeout(() => {
        stopPedalTest();
        done(last, flips >= 2 || (flips === 1 && extremesOnly));
      }, PEDAL_SETTLE_MS);
    };
    midi.addEventListener('cc', pedalListener);
    pedalTimer = setTimeout(() => {
      stopPedalTest();
      pedalIdle(PEDAL_NONE);
    }, PEDAL_WAIT_MS);
  }
  function startPedalTest() {
    if (!midi) {
      pedalIdle('MIDI is not available.');
      return;
    }
    pressStep('Press your sustain pedal now and keep it down…');
  }
  function pressStep(prompt) {
    pedalStep('press', prompt, null, (down, tapped) => {
      // a quick tap ends on the released value: ask again rather than read it as "pressed"
      if (tapped) return pressStep('Press the pedal and keep it down until “Now let go” appears…');
      pedalStep('release', 'Now let go of the pedal…', down, (up) => pedalResult(down, up));
    });
  }
  function pedalResult(down, up) {
    const invert = inferPedalPolarity(down, up);
    const kids = [];
    if (invert === null) {
      kids.push(h('span.st-pedal-result', { dataset: { invert: 'unknown' },
        text: `Your pedal sent ${down} pressed and ${up} released — that doesn’t tell which way round it is. Keep it `
          + 'down until “Now let go” appears, then test again.' }));
    } else {
      const cur = !!S().pedalInvert;
      const msg = invert
        ? `Your pedal sent ${down} pressed and ${up} released — it works the other way round. If it was held down `
          + 'when the keyboard was switched on or plugged in, let go, unplug and replug the keyboard, and test again first.'
        : `Your pedal sent ${down} pressed and ${up} released — normal polarity.`;
      kids.push(h('span.st-pedal-result', { dataset: { invert: String(invert) }, text: msg }));
      if (invert !== cur) {
        kids.push(btn(invert ? 'Invert pedal' : 'Turn invert off', () => {
          store.set('settings.pedalInvert', invert);
          pedalIdle(invert ? 'Pedal inverted. Press it again to check sustain.' : 'Pedal set to normal.');
        }, { class: 'st-pedal-apply' }));
      } else kids.push(h('span.st-hint', { text: 'Your setting is already right.' }));
    }
    kids.push(btn('Test again', startPedalTest, { class: 'st-pedal-again' }));
    pedalShow(...kids);
  }
  pedalIdle();

  const velHint = h('p.st-hint.st-vel-hint', { 'aria-live': 'polite' });
  settingBinds.push({ key: 'velocitySens', apply: (s) => setText(velHint, VEL_HINTS[s.velocitySens] || VEL_HINTS.normal) });
  // v11-touch: per-keyboard touch curves, remember / forget (BACKLOG A "Custom key sensitivity", B "first input")
  const keyboards = mountKeyboards({ store, controller, midi, listen, toast });
  cleanups.push(() => keyboards.destroy());
  settingBinds.push({ key: 'keyboards', apply: () => keyboards.render() });
  settingBinds.push({ key: 'touchCurves', apply: () => keyboards.render() }); // TOUCH2: the curve library
  settingBinds.push({ key: 'dynamicRange', apply: () => keyboards.render() }); // the Range slider

  // MIDI Learn table. UIC (UIA review O1): one level row per slot of the current song (learnRowsFor), rebuilt when
  // the song, its slot count or a past-the-count mapping changes; a 4-slot song keeps the 1.x rows.
  const learnBody = h('tbody');
  const learnCells = new Map(); // id → {map, learnBtn}
  const learnNotes = new Map(); // id → message shown in the row for a few seconds (e.g. sustain pedal refused)
  let learningId = null;
  let learnKey = '';
  // 2.x step 5 (O-AW-ML): custom mappings (any continuous param, learned from Edit's slider menu) sit in their own
  // tbody under the fixed rows, each with Remove (the row goes with its mapping)
  const learnCustomBody = h('tbody.st-learn-custom', { 'aria-label': 'Your parameter knobs' });
  const learnCustomHead = h('tr.st-learn-group', {}, h('th', { colspan: 3, scope: 'colgroup',
    text: 'Parameter knobs (right-click a slider in Edit to add one)' }));
  function syncLearnRows(state = store.get()) {
    const song = state.songs && state.songs[state.settings.currentSongId];
    const n = song && song.patch && Array.isArray(song.patch.slots) ? song.patch.slots.length : SLOT_COUNT;
    const ids = learnRowsFor(n, state.settings.midiLearn);
    const custom = customLearnIds(state.settings.midiLearn);
    const key = `${ids.join('|')}#${custom.join('|')}`;
    if (key === learnKey) return false;
    learnKey = key;
    const rowsOf = (list, isCustom) => list.map((id) => {
      let c = learnCells.get(id);
      if (!c) {
        const name = learnNameNow(id);
        const map = h('td.st-map', { text: '—' });
        const learnBtn = btn('Learn', () => toggleLearn(id), { class: 'st-learn', 'aria-label': `Learn ${name}`, disabled: !midi });
        const clearBtn = btn(isCustom ? 'Remove' : 'Clear', () => {
          if (typeof controller.clearLearn === 'function') controller.clearLearn(id);
          else store.setMidiLearn(id, null);
        }, { class: isCustom ? 'st-clear st-remove' : 'st-clear',
          'aria-label': `${isCustom ? 'Remove' : 'Clear'} ${name}` });
        // pl7-skeptic R2-4: without rig.plugins (the switch off, or not the Mac app) a plugin mapping can't fire, so
        // its row offers Remove only: a Learn there would store a mapping that never fires in this build
        const canLearn = !isPluginControl(id) || !!(rig && rig.plugins);
        const th = h('th', { scope: 'row', text: name });
        const tr = h('tr', { dataset: { control: id } }, th, map,
          h('td.st-learn-btns', {}, ...(canLearn ? [learnBtn] : []), clearBtn));
        c = { tr, th, map, learnBtn, clearBtn, custom: isCustom };
        learnCells.set(id, c);
      }
      return c.tr;
    });
    // cells of rows that left the table are kept (cheap, at most 12) so a pending learn keeps its button
    learnBody.replaceChildren(...rowsOf(ids, false));
    for (const id of [...learnCells.keys()]) {
      if (learnCells.get(id).custom && !custom.includes(id) && id !== learningId) learnCells.delete(id);
    }
    learnCustomHead.firstChild.textContent = custom.some(isPluginControl)
      ? 'Parameter knobs and plugin buttons (right-click a slider in Edit to add a knob)'
      : 'Parameter knobs (right-click a slider in Edit to add one)';
    learnCustomBody.replaceChildren(...(custom.length ? [learnCustomHead] : []), ...rowsOf(custom, true));
    return true;
  }
  /** UI-10: a level row follows the song's instrument at its place ("Instrument 2 level (now Warm Pad)"). */
  function nameLearnRows() {
    for (const [id, c] of learnCells) {
      if (slotGainIndex(id) === null) continue;
      const name = learnNameNow(id);
      if (c.th.textContent === name) continue;
      setText(c.th, name);
      c.learnBtn.setAttribute('aria-label', `Learn ${name}`);
      c.clearBtn.setAttribute('aria-label', `${c.custom ? 'Remove' : 'Clear'} ${name}`);
    }
  }
  syncLearnRows();
  nameLearnRows();
  cleanups.push(store.subscribe((state) => {
    if (syncLearnRows(state)) renderLearn(state.settings);
    nameLearnRows();
  }));
  function renderLearn(s = S()) {
    const ml = s.midiLearn || {};
    for (const [id, c] of learnCells) {
      if (id === learningId) {
        setText(c.map, 'Move a knob/fader or press a key/pad…');
        setText(c.learnBtn, 'Cancel');
        c.learnBtn.classList.add('on');
      } else {
        const note = learnNotes.get(id);
        setText(c.map, note || mappingText(ml[id], id));
        c.map.classList.toggle('st-map-note', !!note);
        setText(c.learnBtn, 'Learn');
        c.learnBtn.classList.remove('on');
      }
      c.clearBtn.disabled = !ml[id];
    }
  }
  settingBinds.push({ key: 'midiLearn', apply: renderLearn });
  async function toggleLearn(id) {
    if (learningId === id) {
      learningId = null;
      if (typeof controller.cancelLearn === 'function') controller.cancelLearn();
      else midi?.cancelLearn?.();
      renderLearn();
      return;
    }
    learningId = id;
    learnNotes.delete(id);
    renderLearn();
    let r = null;
    try {
      if (typeof controller.learn === 'function') r = await controller.learn(id);
      else if (midi) {
        const res = await midi.learn(id);
        if (res) {
          r = res.cc !== undefined ? { cc: res.cc, channel: res.channel } : { note: res.note, channel: res.channel };
          store.setMidiLearn(id, r);
        }
      }
    } catch (err) {
      console.warn('[settings] learn failed', err);
    }
    if (learningId === id) {
      learningId = null;
      if (r && r.error) {
        const msg = LEARN_MESSAGES[r.error] || 'That control can’t be used here — try a different one.';
        learnNotes.set(id, msg);
        setTimeout(() => {
          if (learnNotes.get(id) === msg) {
            learnNotes.delete(id);
            renderLearn();
          }
        }, 6000);
        toast(msg, 'warn');
      } else if (r) {
        // skeptic midi-learn-any C1: the learn took the control from a mapping that would have sat dead beside it
        const took = Array.isArray(r.replaced) && r.replaced.length
          ? ` (it was ${r.replaced.map(learnNameNow).join(', ')})` : '';
        toast(`${learnNameNow(id)} → ${mappingText(r)}${took}`);
      }
      else toast('Nothing was received — press Learn and try again', 'warn');
    }
    renderLearn();
  }

  // MIDIMON (2.6, D79): what the keyboard sends, in plain words; drawn (and listening) only while its page is open
  const openMonitor = () => !!subs.open('keyboards', 'midi-monitor', { title: 'MIDI monitor', from: monitorLink,
    render: (box) => mountMidiMonitor(box, { midi, store }) });
  const monitorLink = h('button.st-sub-link', { type: 'button', 'data-testid': 'settings-midi-monitor',
    on: { click: openMonitor } }, h('span.st-sub-name', { text: 'MIDI monitor' }),
  h('span.st-sub-sum', { text: 'See what your keyboard, pedals and knobs send.' }),
  h('span.st-sub-chev', { 'aria-hidden': 'true', text: '›' }));
  subs.provide('keyboards', (key) => key === 'midi-monitor' && openMonitor());

  place('keyboards',
    h('section.st-section', { 'aria-label': 'MIDI', 'data-section': 'midi' },
      h('h2.st-h2', { text: 'MIDI keyboard' }),
      row('Input', h('div.st-inline', {}, midiSelect, midiStatus)),
      // UI-9 (DESIGN-E): whose touch this is, and which wins (Edit's per-sound Touch follows it by default)
      row('Touch', seg('velocitySens', VEL_OPTS, 'Touch sensitivity').el,
        'Your keyboard on this device. Every sound whose Touch in Edit is Follow keyboard plays with it.'),
      velHint,
      keyboards.el,
      row('Sustain pedal', h('div.st-inline', {}, tog('pedalInvert', 'Reversed').el),
        'On if notes hold with your foot off. The test below can decide.'),
      pedalBox,
      monitorLink,
    ),
  );
  // Lane S (DECISIONS D6): what a Program Change does and the one channel it listens on. O-AW-3: both choices are
  // written explicitly (absent reads 'switch' while PC is on, a 1.x library); turning PC on writes 'cue' (store.set)
  const pcAction = C.segmented({
    label: 'Program buttons',
    options: [
      { value: 'cue', label: 'Cue (Go plays it)' },
      { value: 'switch', label: 'Switch now' },
    ],
    onChange: (v) => store.set('settings.programChangeAction', v === 'switch' ? 'switch' : 'cue'),
  });
  pcAction.el.dataset.bind = 'settings.programChangeAction';
  pcAction.el.dataset.testid = 'setting-pc-action';
  comps.push(pcAction);
  const applyPcAction = (s) => pcAction.set(programChangeOf(s).action);
  settingBinds.push({ key: 'programChangeAction', apply: applyPcAction });
  settingBinds.push({ key: 'programChange', apply: applyPcAction }); // O-AW-3: an absent action reads per on/off
  pcAction.set(programChangeOf(S()).action);
  const pcChannel = h('select.ed-select.st-pc-channel', {
    'aria-label': 'Program Change channel', 'data-testid': 'setting-pc-channel',
  }, h('option', { value: '', text: 'Any channel' }),
  ...Array.from({ length: 16 }, (_, i) => h('option', { value: String(i), text: `Channel ${i + 1}` })));
  pcChannel.dataset.bind = 'settings.programChangeChannel';
  listen(pcChannel, 'change', () => store.set('settings.programChangeChannel',
    pcChannel.value === '' ? null : Number(pcChannel.value)));
  const applyPcChannel = (s) => {
    const ch = programChangeOf(s).channel;
    pcChannel.value = ch === null ? '' : String(ch);
  };
  settingBinds.push({ key: 'programChangeChannel', apply: applyPcChannel });
  applyPcChannel(S());
  advanced('keyboards',
    row('Song buttons', tog('programChange', 'Keyboard picks songs').el,
      'The keyboard’s program buttons choose songs: 1 = the first song in the setlist, 2 = the second, …'),
    row('Program buttons', pcAction.el, 'Cue: the song waits for Go (a footswitch, Enter or the Go button).'),
    row('Program channel', pcChannel, 'Only this channel picks songs, so another keyboard’s patch change can’t.'),
  );
  advanced('sound',
    row('Clock out', clockSelect, 'MIDI clock while the click runs, so a drum machine or delay pedal follows.'),
  );
  const learnSection = h('section.st-section', { 'aria-label': 'MIDI Learn', 'data-section': 'learn' },
    h('h2.st-h2', { text: 'MIDI Learn' }),
    h('p.st-hint', { text: 'Press Learn, then move a knob, fader or pedal, or press a key or pad. A fader takes over '
      + 'once it passes the current level. The sustain pedal always sustains and can’t be mapped.' }),
    h('table.st-learn-table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Control' }),
      h('th', { text: 'Mapped to' }), h('th', { text: '' }))), learnBody, learnCustomBody),
  );

  // =============================================================================================================
  // Pads, keyboard, library, diagnostics, about
  // =============================================================================================================
  const padInfo = h('p.st-hint.st-pad-info');
  const padStatus = h('p.st-pad-status', { 'aria-live': 'polite' });
  const padFileInput = h('input', { type: 'file', multiple: true, accept: 'audio/*,.mp3,.wav,.ogg,.m4a,.aif,.aiff,.flac', hidden: true, 'aria-label': 'Choose pad files' });
  let objectUrls = [];
  let attachedThisSession = false;
  const canFsa = typeof globalThis.showDirectoryPicker === 'function';

  function padSummary(info) {
    if (!info) return;
    if (info.error) {
      if (info.error !== 'missing') console.warn('[settings] pads', info.error);
      setText(padStatus, info.error === 'missing' ? 'My Pads folder not found — is the drive plugged in?' : 'The My Pads folder could not be read.');
      return;
    }
    const un = info.unmatched || [];
    setText(padStatus, `${info.count} of ${info.total} pad file${info.total === 1 ? '' : 's'} matched to a key${un.length ? `; not recognised: ${un.slice(0, 4).join(', ')}${un.length > 4 ? '…' : ''}` : ''}.`);
  }
  listen(controller, 'pads', (e) => padSummary(e.detail));
  // the controller reattached a remembered Chrome folder at start-up (no prompt): hide Reconnect
  listen(controller, 'pads-restored', (e) => {
    attachedThisSession = true;
    padSummary(e.detail);
    renderPadInfo();
  });
  function attachFiles(files, folderSetting) {
    for (const u of objectUrls) URL.revokeObjectURL(u);
    objectUrls = [];
    const list = files.map((f) => {
      const url = URL.createObjectURL(f.file);
      objectUrls.push(url);
      return { name: f.name, url };
    });
    const info = controller.attachPads(list);
    attachedThisSession = true;
    if (folderSetting !== undefined) store.set('settings.padFolder', folderSetting);
    padSummary(info);
    renderPadInfo();
    return info;
  }
  async function choosePads() {
    if (canPadFolder && typeof rig.choosePadFolder === 'function') {
      const r = await rig.choosePadFolder();
      if (!r || r.error || !r.path) {
        if (r && r.error) {
          console.warn('[settings] choosePadFolder', r.error);
          toast('That folder could not be opened. Try choosing it again.', 'error');
        }
        return;
      }
      // D54 (lane N4): the native app's folder is kind 'electron' too: a folder the shell opens by path (the store,
      // D11 and this view treat both shells alike); `name` is what the iPad shows (its path is a container path)
      store.set('settings.padFolder', { kind: 'electron', path: r.path, ...(typeof r.name === 'string' && r.name
        ? { name: r.name } : {}) });
      padSummary(await controller.reloadPads());
      renderPadInfo();
      return;
    }
    if (canFsa) {
      let handle;
      try {
        handle = await globalThis.showDirectoryPicker({ id: 'worship-rig-pads', mode: 'read' });
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          console.warn('[settings] showDirectoryPicker', err);
          toast('That folder could not be opened. Try choosing it again.', 'error');
        }
        return;
      }
      await saveHandle(handle);
      attachFiles(await listDirectory(handle), { kind: 'fsa', name: handle.name });
      return;
    }
    padFileInput.click();
  }
  async function reconnectPads() {
    const pf = S().padFolder;
    if (pf && pf.kind === 'electron') {
      padSummary(await controller.reloadPads());
      return;
    }
    const handle = await loadHandle();
    if (!handle) {
      toast('Choose the pad folder again', 'warn');
      return choosePads();
    }
    try {
      const perm = (await handle.queryPermission?.({ mode: 'read' })) === 'granted' || (await handle.requestPermission?.({ mode: 'read' })) === 'granted';
      if (!perm) throw new Error('permission denied');
      attachFiles(await listDirectory(handle));
    } catch (err) {
      console.warn('[settings] reconnect pads', err);
      toast('The My Pads folder could not be reopened. Choose it again.', 'error');
    }
  }
  listen(padFileInput, 'change', () => {
    const files = [...(padFileInput.files || [])].filter((f) => AUDIO_EXT.test(f.name)).map((f) => ({ name: f.name, file: f }));
    padFileInput.value = '';
    if (files.length) attachFiles(files, null);
  });
  const padButtons = h('div.st-inline');
  function renderPadInfo(s = S()) {
    const pf = s.padFolder;
    setText(
      padInfo,
      !pf
        ? attachedThisSession
          ? 'Using the pad files you picked (pick them again after a restart).'
          : 'No My Pads folder yet — songs set to My Pads use the synth drone.'
        : pf.kind === 'electron'
          ? `Folder: ${nativeShell && rig.platform === 'ipados' && pf.name ? pf.name : pf.path}`
          : `Folder: ${pf.name || 'chosen folder'}${attachedThisSession ? '' : ' — press Reconnect to use it this session.'}`,
    );
    const kids = [
      btn(pf ? 'Change pad folder…' : canPadFolder || canFsa ? 'Choose pad folder…' : 'Choose pad files…', choosePads, { class: 'st-pads-choose' }),
      pf && (pf.kind === 'electron' || !attachedThisSession) ? btn(pf.kind === 'electron' ? 'Reload' : 'Reconnect', reconnectPads, { class: 'st-pads-reload' }) : null,
      pf
        ? btn('Forget', () => {
            store.set('settings.padFolder', null);
            controller.attachPads([]);
            attachedThisSession = false;
            setText(padStatus, '');
          })
        : null,
      padFileInput,
    ];
    padButtons.replaceChildren(...kids.filter(Boolean)); // (replaceChildren(null) would insert the text "null")
  }
  settingBinds.push({ key: 'padFolder', apply: renderPadInfo });

  const stats = h('p.st-stats');
  function renderStats() {
    let d = null;
    try {
      d = engine && typeof engine._debugStats === 'function' ? engine._debugStats() : null;
    } catch {
      d = null;
    }
    setText(stats, d ? `Decoded samples: ${Number(d.decodedMB || 0).toFixed(1)} MB${Number.isFinite(d.pinnedMB) ? ` (${d.pinnedMB.toFixed(1)} MB kept loaded)` : ''}${controller.status?.memory?.note ? ` · ${controller.status.memory.note}` : ''} · Voices: ${d.voices} · Audio nodes: ${d.nodes}${d.retiring ? ` · Retiring: ${d.retiring}` : ''}` : 'Audio engine not started.');
  }

  const importInput = h('input', { type: 'file', accept: '.json,.rigset,application/json', hidden: true, 'aria-label': 'Import library file' });
  // D11: a 1.1.1 file can hold the device settings of the computer it was saved on. They are offered before the
  // import, with a checkbox: ticked when the file's marker is this computer's, unticked otherwise; never silently.
  const importOffer = h('div.st-restore.st-import-offer', { hidden: true, 'data-testid': 'import-device-offer' });
  listen(importInput, 'change', async () => {
    const f = importInput.files && importInput.files[0];
    importInput.value = '';
    if (!f) return;
    const text = await f.text();
    if (ctx.share?.receive(text)) return; // SHARE (D110): a setlist from somebody else has its own dialog
    const check = store.importJSON(text, { replacePristine: true, dryRun: true });
    const canOffer = typeof controller.inspectDeviceSettings === 'function';
    const info = check.ok && check.deviceSettings !== undefined && canOffer
      ? controller.inspectDeviceSettings(check.deviceSettings) : null;
    if (info && info.ok && info.keys.length) offerDeviceSettings(text, info);
    else runImport(text, false);
  });
  function offerDeviceSettings(text, info) {
    const box = h('input', { type: 'checkbox', 'data-testid': 'import-device-check', class: 'st-import-device' });
    box.checked = info.sameMachine;
    const done = () => {
      importOffer.replaceChildren();
      importOffer.hidden = true;
    };
    importOffer.replaceChildren(
      h('span.st-restore-q', { text: info.sameMachine
        ? 'This file also holds the device settings this computer had in Worship Rig 1.x: MIDI input, audio output, '
          + 'pad folder, keyboards, click and more.'
        : 'This file also holds device settings from another computer: MIDI input, audio output, pad folder, '
          + 'keyboards, click and more.' }),
      h('label.st-import-device-row', {}, box,
        h('span', { text: ' Also use its device settings here (only ones not set on this computer yet)' })),
      btn('Import', () => {
        const use = box.checked;
        done();
        runImport(text, use);
      }, { class: 'st-import-device-go', 'data-testid': 'import-device-go' }),
      btn('Cancel', done, { class: 'st-import-device-cancel' }),
    );
    importOffer.hidden = false;
  }
  async function runImport(text, withDevice) {
    // E5: a whole library (a 1.x export) imported into the untouched factory library replaces it, setlists and
    // settings included; into an edited library it is merged, as before
    const r = store.importJSON(text, { replacePristine: true });
    const n = r.ok ? r.songIds.length : 0;
    const okText = r.replaced ? `Library imported: ${n} songs, ${r.setlistIds.length} setlists` : `Imported ${n} songs`;
    toast(r.ok ? okText : r.error || 'That file could not be imported.', r.ok ? 'info' : 'error');
    if (!r.ok || !withDevice || r.deviceSettings === undefined) return;
    let d = null;
    try {
      d = await controller.applyDeviceSettings(r.deviceSettings, { sameMachine: false });
    } catch (err) {
      console.warn('[settings] applyDeviceSettings', err);
    }
    if (d && d.ok) {
      toast(d.applied.length ? `Device settings used: ${d.applied.length}` : 'No device settings were needed: this '
        + 'computer already has its own.');
    }
  }
  const storageNote = h('p.st-hint');
  const li = store.loadInfo || {};
  if (li.status === 'corrupt') setText(storageNote, `The saved library could not be read, so the factory songs were restored. The old data was kept (${li.backupKey}).`);
  else if (li.status === 'future-schema') setText(storageNote, `Your library was saved by a newer version of Worship Rig; it was kept (${li.backupKey}) and a fresh library started.`);

  const backupBox = h('div.st-inline');
  const restoreBox = h('div.st-restore');
  const aboutBox = h('dl.st-about');
  // lane-privacy: the policy link, the last About row in every build (Chrome, 1.x, the Mac and iPad apps). One node,
  // moved on each render, so the v6 Settings' control inventory and search see it inside .st-about. Not .st-doc-link:
  // tests find the GarageBand guide link by that class (first match)
  const privacyLink = h('a.st-privacy-link', { href: PRIVACY_URL, target: '_blank', rel: 'noopener',
    'data-testid': 'about-privacy', text: 'Privacy policy' });
  let aboutInfo = null; // rig.getInfo() of the last renderAbout (Mac app)
  let manualBackupAt = null; // Back up now's last success (Mac app)

  // ---- import latest backup (controller.importLatestBackup; replaces the library after backing it up)
  function restoreIdle() {
    restoreBox.replaceChildren();
    // only where disk backups exist (Electron: rig.latestBackup); in Chrome the button would always say "not available"
    const r = globalThis.rig;
    if (typeof controller.importLatestBackup !== 'function' || !r || typeof r.latestBackup !== 'function') return;
    restoreBox.append(btn('Import latest backup…', restoreAsk, { class: 'st-import-backup', title: 'Replace your library with the newest automatic backup' }));
  }
  function restoreAsk() {
    restoreBox.replaceChildren(
      h('span.st-restore-q', { text: 'Replace your whole library with the newest backup? Your current library is saved as a backup first.' }),
      btn('Replace library', restoreRun, { class: 'ed-danger st-import-backup-confirm' }),
      btn('Cancel', restoreIdle, { class: 'st-import-backup-cancel' }),
    );
    queueMicrotask(() => restoreBox.querySelector('.st-import-backup-cancel')?.focus());
  }
  async function restoreRun() {
    restoreBox.replaceChildren(h('span.st-hint', { text: 'Importing…' }));
    let r = null;
    try {
      r = await controller.importLatestBackup();
    } catch (err) {
      console.warn('[settings] importLatestBackup', err);
      r = { ok: false, error: 'failed' };
    }
    if (r && r.ok) toast(`Library restored from the latest backup (${(r.songIds || []).length} songs)`);
    else {
      const e = r && r.error;
      if (e && e !== 'not available' && e !== 'no backup found') console.warn('[settings] importLatestBackup', e);
      toast(
        e === 'not available'
          ? nativeShell ? 'No automatic backups here. Use Import… with a file you exported.'
            : 'Automatic backups are kept by the Mac app. In Chrome, use Import… with a file you exported.'
          : e === 'no backup found'
            ? 'No backup has been saved yet.'
            : 'The backup could not be imported. Your library was not changed.',
        'warn',
      );
    }
    restoreIdle();
  }
  restoreIdle();

  // ---- restore previous library (D8: controller.restorePreviousLibrary; the kept copies of this browser profile)
  const previousBox = h('div.st-restore.st-previous');
  const KEPT_LABEL = {
    migration: 'kept when 2.0 upgraded it',
    downgrade: 'set aside when an older version opened',
    restore: 'replaced by a restore',
    separate: 'the separate library of Worship Rig 1.1.1',
  };
  function previousIdle() {
    previousBox.replaceChildren();
    if (typeof controller.listPreviousLibraries !== 'function') return;
    let n = 0;
    try {
      n = controller.listPreviousLibraries({ check: false }).length; // (each copy is only checked when listed)
    } catch (err) {
      console.warn('[settings] listPreviousLibraries', err);
    }
    if (!n) return;
    previousBox.append(btn('Restore previous library…', previousList, {
      class: 'st-restore-previous',
      title: 'Replace your library with a copy this browser kept (1.x, 2.0, or before a restore)',
    }));
  }
  function previousList() {
    const rows = controller.listPreviousLibraries();
    const items = rows.map((e) => {
      const when = e.savedAt ? new Date(e.savedAt).toLocaleString() : 'in use';
      const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
      const what = `${e.version} library · ${when} · ${plural(e.songs, 'song')}, ${plural(e.setlists, 'setlist')} · `
        + `${KEPT_LABEL[e.kind] || e.kind}`;
      return h('li.st-previous-row', { 'data-key': e.key },
        h('span.st-previous-what', { text: what }),
        e.restorable
          ? btn('Restore', () => previousAsk(e, what), { class: 'st-previous-restore' })
          : h('span.st-hint', { text: e.error || 'Cannot be restored here.' }));
    });
    previousBox.replaceChildren(
      h('span.st-restore-q', { text: 'Libraries this browser kept, newest first:' }),
      h('ul.st-previous-list', {}, ...items),
      btn('Cancel', previousIdle, { class: 'st-previous-cancel' }),
    );
    queueMicrotask(() => previousBox.querySelector('.st-previous-cancel')?.focus());
  }
  function previousAsk(e, what) {
    previousBox.replaceChildren(
      h('span.st-restore-q', { text: `Replace your whole library with this one (${what})? Your current library is `
        + 'kept first, so you can restore it the same way.' }),
      btn('Replace library', () => previousRun(e), { class: 'ed-danger st-previous-confirm' }),
      btn('Cancel', previousIdle, { class: 'st-previous-cancel' }),
    );
    queueMicrotask(() => previousBox.querySelector('.st-previous-cancel')?.focus());
  }
  async function previousRun(e) {
    previousBox.replaceChildren(h('span.st-hint', { text: 'Restoring…' }));
    let r = null;
    try {
      r = await controller.restorePreviousLibrary(e.key);
    } catch (err) {
      console.warn('[settings] restorePreviousLibrary', err);
      r = { ok: false, error: 'failed' };
    }
    // a failure is already explained by the controller's warning (toasted by main.js)
    if (r && r.ok) toast(`Library restored: ${(r.songIds || []).length} songs (${e.version}).`);
    previousIdle();
  }
  previousIdle();

  // ---- My Samples (user sample instruments; shell: /api/user-samples, rig.openUserSamplesFolder/rescanUserSamples)
  // onboarding O9: the raw folder path sits inside the "Bringing GarageBand instruments over" disclosure with the
  // Terminal steps; outside it only a plain sentence (samplesNote)
  const samplesPath = h('p.st-hint.st-samples-path');
  const samplesNote = h('p.st-hint.st-samples-note');
  const samplesStatus = h('p.st-samples-status', { 'aria-live': 'polite' });
  const samplesBtns = h('div.st-inline');
  const moreSounds = h('div'); // PACKS (D100): settings-packs.js
  const docLink = h('a.st-doc-link', { href: GARAGEBAND_DOC, target: '_blank', rel: 'noopener', text: 'Open the GarageBand guide' });
  listen(docLink, 'click', (e) => {
    const r = globalThis.rig;
    if (r && typeof r.openDoc === 'function') {
      e.preventDefault();
      r.openDoc('garageband-import');
    } else {
      e.preventDefault();
      window.open(new URL(GARAGEBAND_DOC, location.href).href, '_blank', 'noopener');
    }
  });
  const userSampleList = () => {
    try {
      const l = engine && typeof engine.listInstruments === 'function' ? engine.listInstruments() : [];
      return (Array.isArray(l) ? l : [])
        .filter((x) => x && (x.group === 'My Samples' || String(x.ref && x.ref.id).startsWith('user:')));
    } catch {
      return [];
    }
  };
  const userSampleCount = () => userSampleList().length;
  /**
   * MENU900: where the pickers show My Samples instruments, in words: “My Samples”, or the libraries they sit under
   * (only a manifest group names one: “Sunday Keys” and “My Samples”; components/instrument-catalog.js), A–Z.
   */
  const userSamplesWhere = () => {
    const libs = userLibraries(userSampleList()).map((l) => `“${l.name}”`);
    if (!libs.length) return `“${USER_LIBRARY}”`;
    if (libs.length > 3) return `${libs.slice(0, 2).join(', ')} and ${libs.length - 2} more libraries`;
    return libs.length === 1 ? libs[0] : `${libs.slice(0, -1).join(', ')} and ${libs.at(-1)}`;
  };
  async function userSamplesInfo() {
    const r = globalThis.rig;
    if (r && typeof r.getInfo === 'function') {
      try {
        const info = await r.getInfo();
        if (info && info.userSamplesDir) return { dir: info.userSamplesDir, supported: true };
      } catch {
        /* fall through */
      }
    }
    // Chrome: the local server advertises the feature in /api/health; only then ask /api/user-samples (no 404 noise)
    try {
      const hr = await fetch('/api/health', { cache: 'no-store' });
      const hj = hr.ok ? await hr.json() : null;
      const on = !!(hj && (hj.userSamples === true || (Array.isArray(hj.features) && hj.features.includes('user-samples'))));
      if (!on) return { dir: null, supported: false };
      const ur = await fetch('/api/user-samples', { cache: 'no-store' });
      const uj = ur.ok ? await ur.json() : null;
      const dir = uj && (uj.dir || uj.path || uj.folder || uj.root) ? String(uj.dir || uj.path || uj.folder || uj.root) : null;
      return { dir, supported: true };
    } catch {
      return { dir: null, supported: false };
    }
  }
  let samplesNeedReload = false;
  async function renderSamples() {
    const r = globalThis.rig;
    const { dir, supported } = await userSamplesInfo();
    const n = userSampleCount();
    setText(samplesPath, dir ? `Folder: ${dir}` : supported ? 'Your My Samples folder is ready.' : 'My Samples isn’t turned on here.');
    samplesPath.title = dir || '';
    setText(samplesNote, supported ? '' : nativeShell ? 'My Samples isn’t in this version of the app yet.'
      : 'My Samples isn’t turned on here — start Worship Rig with its normal launcher to use it.');
    samplesNote.hidden = supported;
    setText(
      samplesStatus,
      samplesNeedReload
        ? 'New samples are picked up when Worship Rig restarts — press Reload now (sound stops for a moment).'
        : n
          ? `${n} sample instrument${n === 1 ? '' : 's'} in the instrument picker under ${userSamplesWhere()}.`
          : 'No sample instruments yet.',
    );
    const kids = [];
    // the Windows app: its own window for a folder or a zip, and what comes of it (page/drop.js); dropping does the same
    if (r && typeof r.addSamples === 'function') {
      const add = (kind) => async () => {
        const did = await r.addSamples(kind);
        if (did && did.added) renderPacks();
        renderSamples();
      };
      kids.push(btn('Add a folder…', add('folder'), { class: 'st-samples-add', title: 'A sound pack, or a folder that holds '
        + 'several. You can also drop it on the window' }), btn('Add a zip…', add('zip'), { class: 'st-samples-add-zip' }));
    }
    if (r && typeof r.openUserSamplesFolder === 'function') kids.push(btn('Open folder', () => openSamplesFolder(), { class: 'st-samples-open' }));
    // no Rescan without server support: the controller would request a route that isn't there (a 404 = console error)
    if (supported) kids.push(btn('Rescan', rescanSamples, { class: 'st-samples-rescan', title: 'Look for new or changed sample instruments' }));
    if (samplesNeedReload) kids.push(btn('Reload', () => location.reload(), { class: 'st-samples-reload', title: 'Restart the sound engine to load new samples' }));
    samplesBtns.replaceChildren(...kids);
  }
  async function openSamplesFolder() {
    try {
      const res = await globalThis.rig.openUserSamplesFolder();
      if (res && res.error) throw new Error(res.error);
    } catch (err) {
      console.warn('[settings] openUserSamplesFolder', err);
      toast('The My Samples folder could not be opened.', 'error');
    }
  }
  async function rescanSamples() {
    const before = userSampleCount();
    const btnEl = samplesBtns.querySelector('.st-samples-rescan');
    if (btnEl) btnEl.disabled = true;
    try {
      // controller.rescanUserSamples() re-reads the folder (Electron IPC or the server) and, when the engine can,
      // reloads the instrument list live (engine.reloadManifests); otherwise it warns and a restart is needed.
      let res = null;
      if (typeof controller.rescanUserSamples === 'function') res = await controller.rescanUserSamples();
      else if (engine && typeof engine.reloadManifests === 'function') {
        await engine.reloadManifests();
        res = { reloaded: true };
      } else {
        const r = globalThis.rig;
        if (r && typeof r.rescanUserSamples === 'function') res = await r.rescanUserSamples();
        res = { ...(res || {}), reloaded: false };
      }
      if (res && res.error) {
        console.warn('[settings] rescan user samples', res.error); // the controller already told the user
      } else if (res && res.reloaded) {
        samplesNeedReload = false;
        window.dispatchEvent(new CustomEvent('rig-instruments-changed'));
        const n = userSampleCount();
        toast(n === before ? `No new sample instruments (${n} in My Samples).` : `${n} sample instrument${n === 1 ? '' : 's'} ready in My Samples.`);
      } else samplesNeedReload = true;
    } catch (err) {
      console.warn('[settings] rescan user samples', err);
      toast('The My Samples folder could not be scanned.', 'error');
    }
    // O-AW-PP: a pack's songs/ sit in the same folders; reading them here finds a first pack without a restart
    if (canPacks() && typeof controller.rescanPatchPacks === 'function') {
      await controller.rescanPatchPacks().catch((err) => console.warn('[settings] rescan patch packs', err));
      renderPacks();
    }
    await renderSamples();
  }
  // ---- Patch packs + Song bank (2.x step 1, DECISIONS O-AW-PP; the bank picker is provisional). Shown only when
  // the server lists pack songs (controller.patchPacks().enabled), so a setup without packs looks as before.
  const packsLine = h('p.st-packs-status', { 'aria-live': 'polite', hidden: true });
  const packsBtns = h('div.st-inline.st-packs', { hidden: true });
  const bankSearch = h('input.st-bank-search', {
    type: 'search', placeholder: 'Search title or artist', 'aria-label': 'Search the Song bank',
  });
  const bankList = h('ul.st-bank-list');
  // UI v6 U3: open({section: 'bank'}) (the v6 sidebar's Setlist › + Add song › From the Song bank) lands here, open
  const bankBox = h('details.st-bank', { hidden: true, 'data-section': 'bank' },
    h('summary', { text: 'Song bank' }),
    h('p.st-hint', { text: 'Songs from bank packs are not added on their own. Add the ones you need.' }),
    bankSearch,
    bankList,
  );
  const canPacks = () => !!(controller && typeof controller.patchPacks === 'function');
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  function renderBank(p) {
    const items = searchBank(p.bank, bankSearch.value);
    const rows = items.map((it) => {
      const bits = [it.artist, it.originalKey && `Key ${it.originalKey}`, it.bpm && `${it.bpm} BPM`, it.timeSig]
        .filter(Boolean);
      // skeptic PP-3: every row's button names its song for screen readers (not ten "Add to library"s)
      const add = it.inLibrary
        ? btn('In library', () => {}, { class: 'st-bank-add', disabled: true, 'aria-label': `${it.title}: in library` })
        : btn('Add to library', () => addBankSong(it.packId),
          { class: 'st-bank-add', 'aria-label': `Add ${it.title} to library` });
      return h('li.st-bank-item', { 'data-pack-id': it.packId },
        h('span.st-bank-title', { text: it.title }),
        h('span.st-bank-meta', { text: bits.join(' · ') }),
        add,
      );
    });
    const none = p.bank.length ? 'No song matches.' : 'The Song bank is empty.';
    if (!rows.length) rows.push(h('li.st-bank-none', { text: none }));
    bankList.replaceChildren(...rows);
  }
  function renderPacks() {
    const p = canPacks() ? controller.patchPacks() : null;
    const on = !!(p && p.enabled && p.songs > 0);
    packsLine.hidden = !on;
    packsBtns.hidden = !on;
    bankBox.hidden = !(on && p.bankSongs > 0);
    if (!on) return;
    const bank = p.bankSongs ? `, ${p.bankSongs} of them in the Song bank` : '';
    setText(packsLine, `Patch packs: ${plural(p.songs, 'song')} from ${plural(p.packs, 'pack')}${bank}.`);
    const title = 'Look for new or changed patch pack songs';
    packsBtns.replaceChildren(btn('Rescan', rescanPacks, { class: 'st-packs-rescan', title }));
    if (!bankBox.hidden) renderBank(p);
  }
  async function rescanPacks() {
    if (!canPacks() || typeof controller.rescanPatchPacks !== 'function') return null;
    const b = packsBtns.querySelector('.st-packs-rescan');
    if (b) b.disabled = true;
    let r = null;
    try {
      r = await controller.rescanPatchPacks();
    } catch (err) {
      console.warn('[settings] rescan patch packs', err);
    }
    if (r && r.enabled) {
      const n = r.added.length;
      const u = r.updated.length;
      toast(n || u ? `Patch packs: ${plural(n, 'song')} added, ${plural(u, 'song')} updated.`
        : 'Patch packs: nothing new.');
    }
    renderPacks();
    return r;
  }
  function addBankSong(packId) {
    const r = controller.addFromBank(packId);
    if (r && r.ok) {
      const song = store.getSong(r.id);
      const name = song ? song.name : 'the song';
      toast(r.existing ? 'That song is already in your library.' : `Added “${name}” to your library.`);
    } else if (!(r && r.notified)) toast((r && r.error) || 'The song could not be added.', 'error'); // CAP: toasted
    renderPacks();
  }
  listen(bankSearch, 'input', () => canPacks() && renderBank(controller.patchPacks()));
  listen(controller, 'user-patches', () => isOpen && renderPacks());

  // v11-importer (Mac app only): "Import from GarageBand / Logic…" converts instruments in a worker, then Rescans
  const gbImport = rig && typeof rig.garageBandScan === 'function' && typeof rig.garageBandImport === 'function'
    ? mountGarageBandImport({ rig, h, btn, rescan: () => rescanSamples(), host: dialog })
    : null;
  if (gbImport) cleanups.push(() => gbImport.destroy());
  // DELSOUNDS (Mac app only, R9): "Delete sounds…" moves sounds the user added to the Trash, then Rescans
  const delSounds = rig && typeof rig.deletableSamples === 'function' && typeof rig.trashUserSamples === 'function'
    ? mountDeleteSamples({ rig, h, btn, store, toast, rescan: () => rescanSamples(), host: dialog,
      bankSongs: () => (controller && typeof controller.bankSongs === 'function' ? controller.bankSongs() : []) })
    : null;
  if (delSounds) cleanups.push(() => delSounds.destroy());
  /** Windows: where the Mac's GarageBand steps are. Its packs play here as they are. */
  function macSoundsHowTo() {
    return h('details.st-howto', {},
      h('summary', { text: 'Bringing sounds from a Mac' }),
      samplesPath,
      h('ol.st-howto-steps', {},
        h('li', { text: 'On the Mac, open Settings › Sounds & Samples in Worship Rig and press Open folder.' }),
        h('li', { text: 'Bring the pack folders you want, or a zip of them, to this PC (a USB stick will do).' }),
        h('li', { text: 'Drop them on this window, or press Add a folder… or Add a zip…. They show up under “My Samples” in the '
          + 'instrument picker.' }),
      ),
      h('p.st-hint', { text: 'Importing from GarageBand or Logic itself works on the Mac only. For your own playing only: '
        + 'Apple’s sounds must not be shared or copied to other people.' }));
  }
  /** Windows, an alpha: what a report needs, where newer versions are, and what isn't there yet. */
  function windowsAbout() {
    const said = h('p.st-status', { 'aria-live': 'polite' });
    return h('div.st-windows', { 'data-testid': 'windows-about' },
      h('p.st-hint', { text: 'An early version for Windows. Please don’t rely on it in a service yet.' }),
      h('div.st-inline', {},
        btn('Copy details', async () => {
          const r = await rig.copyDetails();
          setText(said, r && r.ok ? 'Copied. Paste it into your report and say what you did and what you heard.'
            : 'The details could not be copied. Try again.');
        }, { 'data-testid': 'copy-details' }),
        btn('Open log folder', () => rig.openLogs()),
        btn('All versions…', () => rig.openReleases(), { title: 'Opens the download page in your browser' }),
      ),
      said,
      h('p.st-hint', { text: 'Not on Windows: importing from GarageBand, and Audio Units '
        + '(they only exist on the Mac).' }));
  }
  async function renderAbout() {
    const rows = [];
    let info = null;
    if (isApp && typeof rig.getInfo === 'function') {
      try {
        info = await rig.getInfo();
      } catch {
        info = null;
      }
    }
    aboutInfo = info && !info.error ? info : null; // UI v6 U6: the About summary
    if (info && !info.error && nativeShell) {
      // lane N0: the native app has no Electron and no local server (rig://app), so neither row
      rows.push(['Version', `${info.version || '?'} (${appName})`]);
      if (info.build) rows.push(['Build', String(info.build)]);
      if (info.backupsDir) rows.push(['Backups', info.backupsDir]);
      if (info.recordingsDir) rows.push(['Recordings', info.recordingsDir]);
      // LIC-F1: the app carries LICENSE, LICENSES.md and the third-party notices in its Licenses folder
      if (Array.isArray(info.licenses) && info.licenses.length) {
        rows.push(['Licenses', `PolyForm Noncommercial 1.0.0; ${info.licenses.length} license files (LICENSE, `
          + 'LICENSES.md, third-party notices) in the app’s Licenses folder']);
      }
    } else if (info && !info.error) {
      rows.push(['Version', `${info.version || '?'} (Mac app)`], ['Electron', info.electron || '?'], ['Local server port', String(info.port ?? location.port)]);
      if (info.backupsDir) rows.push(['Backups', info.backupsDir]);
      if (info.recordingsDir) rows.push(['Recordings', info.recordingsDir]);
    } else if (nativeShell) {
      rows.push(['Mode', appName]);
    } else {
      rows.push(['Mode', 'Chrome'], ['Local server', location.host]);
    }
    aboutBox.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]),
      h('dt', { text: 'Privacy' }),
      h('dd', {}, privacyLink, ': what stays here and what is sent (opens in your browser)'));
    backupBox.replaceChildren();
    if (shellBackups) {
      backupBox.append(
        btn('Back up now', async () => {
          const r = await rig.backupNow(store.exportJSON({ pretty: false }));
          if (r && r.error) console.warn('[settings] backupNow', r.error);
          else if (r) {
            manualBackupAt = Date.now(); // UI v6 U6: the Library & Backup summary
            v6?.refresh?.(); // UI6-U6 skeptic F6: at once, not at the next store write
          }
          toast(r && !r.error ? 'Backup saved' : 'The backup could not be saved.', r && !r.error ? 'info' : 'error');
        }),
        typeof rig.openFolder === 'function' ? btn('Open backups folder', () => rig.openFolder('backups')) : null,
      );
    } else backupBox.append(h('span.st-hint', { text: 'Automatic backups (last 10) run in the Mac app. In Chrome, use Export library.' }));
  }

  place('samples',
    h('section.st-section', { 'aria-label': 'My Pads', 'data-section': 'pads' },
      h('h2.st-h2', { text: 'My Pads folder' }),
      padInfo,
      padButtons,
      padStatus,
      h('p.st-hint', { text: 'For songs whose drone is set to My Pads. Put the key in each file name, e.g. '
        + '“Pad - Eb.mp3” or “Warm Pad F#m.wav”.' }),
    ),
    h('section.st-section.st-samples', { 'aria-label': 'My Samples', 'data-section': 'samples' },
      h('h2.st-h2', { text: 'My Samples' }),
      h('p.st-hint', { text: isWindows(rig)
        ? 'Extra sampled instruments you add.' : 'Extra sampled instruments on this Mac, such as GarageBand’s pianos.' }),
      samplesNote,
      samplesBtns,
      samplesStatus,
      moreSounds,
      packsLine,
      packsBtns,
      bankBox,
      gbImport ? h('div.st-inline.st-gb-entry', {}, gbImport.button) : null,
      gbImport ? gbImport.line : null,
      delSounds ? h('div.st-inline.st-del-entry', {}, delSounds.button) : null,
      isWindows(rig) ? macSoundsHowTo() : h('details.st-howto', {},
        h('summary', { text: gbImport ? 'More about GarageBand instruments' : 'Bringing GarageBand instruments over' }),
        samplesPath,
        // v11-importer: the Mac app has the button above; the Chrome version keeps the Terminal steps
        gbImport
          ? h('p.st-hint', {}, 'Import from GarageBand / Logic… converts them into the My Samples folder. The same '
            + 'tool also runs in Terminal: ', h('code', { text: 'node tools/import-garageband.mjs --list' }), '.')
          : h('ol.st-howto-steps', {},
            h('li', {}, 'On the Mac, open Terminal in the Worship Rig folder and run ', h('code', { text: 'node tools/import-garageband.mjs --list' }), ' to see what GarageBand has installed.'),
            h('li', {}, 'Import one, e.g. ', h('code', { text: 'node tools/import-garageband.mjs --import "Steinway"' }), '. It is copied into the My Samples folder.'),
            h('li', { text: 'Press Rescan (or restart Worship Rig). It shows up under “My Samples” in the instrument picker.' }),
          ),
        h('p.st-hint', { text: 'For your own playing only — Apple’s sounds must not be shared or copied to other people.' }),
        docLink,
      ),
    ),
  );
  // C-SHIP (native DECISIONS D33): chord charts ship in 2.0. settings.chartView, per device, absent = on, false = off
  // (store.js); main.js shows or takes away the chart's entry on Perform when it changes. The hint holds the words a
  // search finds it by (v6 Settings: chart, chords, ChordPro, lyrics)
  const chartTog = C.toggle({ label: 'On', onChange: (v) => store.set('settings.chartView', v ? null : false) });
  chartTog.el.dataset.bind = 'settings.chartView';
  chartTog.el.dataset.testid = 'setting-chart-view';
  comps.push(chartTog);
  settingBinds.push({ key: 'chartView', apply: (st) => chartTog.set(st.chartView !== false) });
  chartTog.set(S().chartView !== false);
  const chartRow = row('Chord charts', chartTog.el, 'The Chart button on Perform: paste or import ChordPro or chords '
    + 'over lyrics; the chords follow Easy Transpose. Off: no Chart button.');
  chartRow.dataset.testid = 'setting-row-chart-view';
  // TAPGO (Ryan 2026-12-03, DECISIONS D6 amendment): what a tap on a song in the setlist does. settings.songTapAction
  // is 'switch' or absent ('cue', D6's default); controller.tapSong reads it. Program Change keeps its own choice
  const songTap = C.segmented({
    label: 'Tapping a song',
    options: [
      { value: 'cue', label: 'Cue it (press GO to play)' },
      { value: 'switch', label: 'Play it at once' },
    ],
    onChange: (v) => store.set('settings.songTapAction', v === 'switch' ? 'switch' : null),
  });
  songTap.el.dataset.bind = 'settings.songTapAction';
  songTap.el.dataset.testid = 'setting-song-tap';
  comps.push(songTap);
  settingBinds.push({ key: 'songTapAction', apply: (st) => songTap.set(songTapOf(st)) });
  songTap.set(songTapOf(S()));
  // UI-24: no "as in 1.x" (a version number is no help choosing)
  const songTapRow = row('Tapping a song', songTap.el, 'In the setlist. Cue: nothing changes until GO (the Go '
    + 'button, Enter or a footswitch). Play it at once: the tapped song switches in. Next, Prev, footswitches and '
    + 'the keyboard’s program buttons keep their own rules.');
  songTapRow.dataset.testid = 'setting-row-song-tap';
  // NEXTSONG (D91): settings.pressGuard is false or absent (on); controller.press reads it
  const guard = C.toggle({ label: 'On', onChange: (v) => store.set('settings.pressGuard', !!v) });
  guard.el.dataset.bind = 'settings.pressGuard';
  guard.el.dataset.testid = 'setting-press-guard';
  comps.push(guard);
  settingBinds.push({ key: 'pressGuard', apply: (st) => guard.set(st.pressGuard !== false) });
  guard.set(S().pressGuard !== false);
  const guardRow = row('Ignore a double press', guard.el, 'Next, Prev or GO pressed twice within a moment counts once, so a '
    + 'foot switch never skips a song. Prev right after Next always goes back.');
  guardRow.dataset.testid = 'setting-row-press-guard';
  const chipsRow = row('Chips per sound', performChips.el, 'Under each fader. 2 = Room and Echo only, for a longer '
    + 'fader.');
  chipsRow.dataset.testid = 'setting-row-perform-chips';
  const perfSection = h('section.st-section', { 'aria-label': 'Perform view', 'data-section': 'perform' },
    h('h2.st-h2', { text: 'Perform view' }),
    chipsRow,
    songTapRow,
    guardRow,
    chartRow,
    // V6ONLY (D64): the "Try the new layout (preview)" row (UI6-U1 O3) is gone: v6 is the only layout from 2.0
  );
  // D24.7: settings.escPanics, per device, absent = off (today's rule: Esc closes what is open first). main.js
  // listens for it only while it is on
  const escTog = tog('escPanics', 'On');
  escTog.el.dataset.testid = 'setting-esc-panics';
  // UI-24: one line (it was five)
  const escRow = row('Esc always panics', escTog.el, os('Off: Esc first closes an open menu. ⌘. (Ctrl+.) always panics.'));
  escRow.dataset.testid = 'setting-row-esc-panics';
  place('look', perfSection);
  place('keyboards',
    h('section.st-section', { 'aria-label': 'Computer keyboard', 'data-section': 'keyboard' },
      h('h2.st-h2', { text: 'Computer keyboard' }),
      // onboarding O5: the whole map (controller KEY_MAP runs to K O L P ;), and where the notes start
      row('Play notes', tog('computerKeyboard', 'Enabled').el, null),
      h('p.st-hint', { text: 'A W S E D F T G Y H U J K O L P ; = notes from middle C (A = C), Z/X = octave, '
        + 'spacebar = sustain, ↑/↓ = mod wheel, ←/→ = previous / next song.' }),
      escRow,
    ),
    learnSection,
  );
  place('library',
    h('section.st-section', { 'aria-label': 'Library', 'data-section': 'backups' },
      h('h2.st-h2', { text: 'Library & backups' }),
      h('div.st-inline', {},
        btn('Export library', () => download(`Worship Rig library ${new Date().toISOString().slice(0, 10)}.json`, store.exportJSON()), { class: 'st-export' }),
        btn('Import…', () => importInput.click(), { class: 'st-import' }),
        importInput,
      ),
      importOffer,
      h('p.st-hint', { text: nativeShell
        ? `This app keeps its own library. To bring one from ${isWindows(rig) ? 'a Mac' : 'Chrome or Worship Rig 1.x'}, Export there and Import here.`
        : 'Chrome and the Mac app keep separate libraries: Export in one, Import in the other.' }),
      storageNote,
      backupBox,
      h('div.st-inline.st-restores', {}, restoreBox, previousBox),
    ),
  );
  const aboutSection = h('section.st-section', { 'aria-label': 'About', 'data-section': 'about' },
    h('h2.st-h2', { text: 'About' }), aboutBox,
    isWindows(rig) && typeof rig.copyDetails === 'function' ? windowsAbout() : null);
  const diag = h('details.st-section.st-diag', { 'aria-label': 'Diagnostics', 'data-section': 'diagnostics' },
    h('summary.st-h2', { text: 'Diagnostics' }), stats);
  place('about', aboutSection, diag);

  // v11-electron (Mac app only): the "update available" line in About (its on/off switch in Mac), global shortcuts in
  // Mac › Menu bar
  const macDeps = { store, rig, h, btn, row, toggle: C.toggle };
  const updates = rig && typeof rig.setUpdateCheck === 'function' ? mountUpdates(macDeps) : null;
  if (updates) {
    updates.el.dataset.section = 'updates';
    aboutSection.append(updates.el);
  }
  const hotkeys = rig && typeof rig.setHotkeys === 'function' ? mountHotkeys(macDeps) : null;
  for (const p of [updates, hotkeys]) if (p) cleanups.push(() => p.destroy());

  // =============================================================================================================
  // Menu bar (docs/menubar-mode.md; C7 menubar-B): menu-bar mode, which set the popover's modes come from,
  // low-resource mode, open at login (Mac app only) and a live resource line (engine._debugStats, 1 s while open)
  // =============================================================================================================
  // the Windows app: an icon by the clock with a menu, and "Start with Windows"
  const mb = isWindows(rig) ? {
    title: 'Running in the background', set: 'Songs in the icon’s menu', keep: 'Keep in the notification area',
    mode: 'Keep playing', modeHint: 'Closing the window keeps the sound running. Worship Rig stays as an icon by the '
      + 'clock (Windows may put it behind the ^ arrow): click it to open the window; right-click it for the songs, Panic '
      + 'and Quit. Until you quit, the PC does not go to sleep by itself.',
    songs: 'Songs in its menu', songsHint: 'The songs (“modes”) to choose from in the icon’s menu, up to 6.',
    low: ' On by itself while the window is closed.', login: 'Start with Windows',
    loginHint: 'Open Worship Rig when you sign in: without its window if “Keep playing” is on.',
    loginFailed: 'Start with Windows could not be changed.',
    loginAsk: 'Windows has this switched off. Switch Worship Rig on in Windows Settings › Apps › Startup.',
  } : {
    title: 'Menu bar', set: 'Menu-bar set', keep: 'Keep in the menu bar',
    mode: 'Menu-bar mode', modeHint: 'Closing the window keeps the sound running; switch modes from the menu-bar icon. '
      + 'Quit from its menu.',
    songs: 'Menu-bar songs', songsHint: 'The songs (“modes”) the menu-bar icon switches between, up to 6.',
    low: ' On by itself while the window is hidden in menu-bar mode.', login: 'Open at login',
    loginHint: 'Start in the menu bar when you log in.', loginFailed: 'Open at login could not be changed.',
    // n7-skeptic N10 (native Mac app): registered, but macOS waits for the user's OK (System Settings opened there);
    // it opens at login only once allowed
    loginAsk: 'Allow Worship Rig in System Settings › General › Login Items to open it at login.',
  };
  const mbSetSelect = h('select.ed-select.st-mb-set', { 'aria-label': mb.set,
    'data-testid': 'setting-mb-set' });
  const mbModes = h('p.st-hint.st-mb-modes', { 'data-testid': 'setting-mb-modes' });
  // L-30: the tray icon has no slot in a full macOS menu bar; main.js toasts once and sets <html data-tray-hidden>
  const mbTrayHidden = h('p.st-hint.st-mb-tray-hidden', { 'data-testid': 'menubar-tray-hidden', hidden: true,
    text: 'The menu-bar icon is hidden — your Mac’s menu bar is full. Hide a few items in System Settings › '
      + 'Control Center, or use the Rig menu › Show Worship Rig.' });
  const syncTrayHidden = (hidden) => { mbTrayHidden.hidden = !hidden; };
  syncTrayHidden(document.documentElement.hasAttribute('data-tray-hidden'));
  listen(controller, 'menu', (e) => {
    if (e.detail?.id === 'trayHidden') syncTrayHidden(true);
    else if (e.detail?.id === 'trayShown') syncTrayHidden(false);
  });
  const mbResource = h('p.st-status.st-mb-resource', { 'data-testid': 'setting-mb-resource' });
  const mbMode = tog('menuBarMode', mb.keep);
  mbMode.el.dataset.testid = 'setting-mb-mode';
  // low-resource: controller.setLowResource when it exists (it also tells the engine), else the setting alone
  const mbLow = C.toggle({
    label: 'Low-resource',
    onChange: (v) => {
      if (typeof controller.setLowResource === 'function') controller.setLowResource(!!v);
      else store.set('settings.lowResource', !!v);
    },
  });
  mbLow.el.dataset.bind = 'settings.lowResource';
  mbLow.el.dataset.testid = 'setting-mb-lowres';
  comps.push(mbLow);
  settingBinds.push({ key: 'lowResource', apply: (s) => mbLow.set(!!s.lowResource) });
  mbLow.set(!!S().lowResource);
  let mbLogin = null;
  if (rig && typeof rig.setLoginItem === 'function') {
    mbLogin = C.toggle({
      label: mb.login,
      onChange: async (v) => {
        const r = await rig.setLoginItem(!!v);
        if (r && r.error) {
          console.warn('[settings] setLoginItem', r.error);
          toast(mb.loginFailed, 'error');
          mbLogin.set(!v);
        } else if (r && r.loginItemStatus === 'requiresApproval') {
          toast(mb.loginAsk, 'info');
          mbLogin.set(false);
        }
      },
    });
    mbLogin.el.dataset.testid = 'setting-mb-login';
    comps.push(mbLogin);
  }
  /** The popover's modes, as the controller will list them (fallback: the contract's rule, computed here). */
  function mbModeNames(state) {
    try {
      const list = controller.modes && typeof controller.modes.list === 'function' ? controller.modes.list() : null;
      if (Array.isArray(list)) return list.map((m) => m.name);
    } catch {
      /* fall through */
    }
    const st = state.settings;
    const own = st.menuBarSetlistId && state.setlists[st.menuBarSetlistId];
    const cur = st.currentSetlistId && state.setlists[st.currentSetlistId];
    const nav = cur && cur.songIds.length ? cur.songIds : state.songOrder || [];
    const ids = own ? own.songIds.slice(0, 6) : nav.slice(0, 3);
    return ids.map((id) => state.songs[id]?.name).filter(Boolean);
  }
  function renderMbSets(state = store.get()) {
    const cur = state.settings.menuBarSetlistId || '';
    const opts = [h('option', { value: '', text: 'Current setlist (first 3 songs)' })];
    for (const id of state.setlistOrder || []) {
      const sl = state.setlists[id];
      if (!sl) continue;
      opts.push(h('option', { value: id, text: `${sl.name || 'Setlist'} (${Math.min(6, sl.songIds.length)})` }));
    }
    mbSetSelect.replaceChildren(...opts);
    mbSetSelect.value = cur && state.setlists[cur] ? cur : '';
    const names = mbModeNames(state);
    setText(mbModes, names.length ? `Modes: ${names.join(' · ')}` : 'No modes yet: add songs to the setlist.');
  }
  listen(mbSetSelect, 'change', () => store.set('settings.menuBarSetlistId', mbSetSelect.value || null));
  settingBinds.push({ key: 'menuBarSetlistId', apply: () => renderMbSets() });
  settingBinds.push({ key: 'currentSetlistId', apply: () => renderMbSets() });
  cleanups.push(
    store.subscribe((state, paths) => {
      const hit = (p) => p === 'setlistOrder' || p.startsWith('setlists') || p === 'songOrder'
        || /^songs\.[^.]+(\.name)?$/.test(p);
      if (paths.some(hit)) renderMbSets(state);
    }),
  );
  function renderMbResource() {
    let d = null;
    try {
      d = engine && typeof engine._debugStats === 'function' ? engine._debugStats() : null;
    } catch {
      d = null;
    }
    const st = controller.status || {};
    const low = d && typeof d.lowResource === 'boolean' ? d.lowResource : !!st.lowResource;
    const parts = [low ? 'Low-resource: on' : 'Low-resource: off'];
    const mm = st.memory && st.memory.mode;
    if (mm) parts.push(mm === 'current-only' ? 'current song kept loaded' : `keeps ${mm}`);
    if (d) {
      if (Number.isFinite(d.pinnedMB)) parts.push(`${d.pinnedMB.toFixed(1)} MB kept loaded`);
      if (Number.isFinite(d.slotLevelTaps)) parts.push(`level taps ${d.slotLevelTaps}`);
      if (Number.isFinite(d.voices)) parts.push(`voices ${d.voices}`);
    }
    setText(mbResource, parts.join(' · '));
    mbResource.dataset.low = String(low);
  }
  let mbTimer = null;
  listen(el, 'settings-open', () => {
    renderMbSets();
    renderMbResource();
    clearInterval(mbTimer);
    mbTimer = setInterval(renderMbResource, 1000);
    const readLogin = mbLogin && (typeof rig.getLoginItem === 'function' ? rig.getLoginItem
      : typeof rig.getMenuBarState === 'function' ? rig.getMenuBarState : null);
    if (readLogin) {
      Promise.resolve(readLogin()).then((r) => {
        if (r && typeof r === 'object' && typeof r.openAtLogin === 'boolean') mbLogin.set(r.openAtLogin);
        else if (typeof r === 'boolean') mbLogin.set(r);
      }, () => {});
    }
  });
  listen(el, 'settings-close', () => {
    clearInterval(mbTimer);
    mbTimer = null;
  });
  cleanups.push(() => clearInterval(mbTimer));
  // Chrome: the popover runs as a small window over BroadcastChannel (same origin); the Mac app uses the tray icon
  const mbOpenMini = isApp ? null : btn('Open mini panel', () => {
    window.open('mini.html', 'worship-rig-mini', 'popup,width=320,height=440');
  }, { class: 'st-mb-open-mini', 'data-testid': 'setting-mb-open-mini' });
  // 2.0 restructure: Settings › Mac in the Mac app; Chrome has no Mac category, so its Menu bar section (mini panel,
  // menu-bar songs, low-resource) closes the Look category instead
  const macCat = panels.has('mac') ? 'mac' : 'look';
  place(macCat,
    h('section.st-section.st-menubar', { 'aria-label': menuBarRows ? mb.title : 'Low-resource mode',
      'data-section': 'menubar', 'data-testid': 'settings-menubar' },
    h('h2.st-h2', { text: menuBarRows ? mb.title : 'Low-resource mode' }),
    menuBarRows ? row(mb.mode, mbMode.el, isApp
      ? mb.modeHint
      : 'Used by the Mac app. In Chrome, keep this tab open and use the mini panel.') : null,
    // onboarding O9: "Modes" defined where it first appears
    menuBarRows ? row(mb.songs, h('div.st-inline', {}, mbSetSelect),
      mb.songsHint) : null,
    menuBarRows ? mbTrayHidden : null,
    menuBarRows ? mbModes : null,
    row('Low-resource', mbLow.el, 'Only the current song stays loaded and the meters stop; the sound is the same.'
      + (menuBarRows ? mb.low : '')),
    mbLogin
      ? row(mb.login, mbLogin.el, mb.loginHint)
      : nativeShell ? null : h('p.st-hint.st-mb-login-hint', { text: 'Open at login is available in the Mac app.' }),
    mbOpenMini ? row('Mini panel', mbOpenMini, 'Mode buttons, master, drone and panic in a small window.') : null,
    hotkeys ? hotkeys.el : null,
    ),
  );
  if (updates) {
    if (macCat === 'mac') {
      place('mac', h('section.st-section', { 'aria-label': 'Updates', 'data-section': 'updates-check' },
        h('h2.st-h2', { text: 'Updates' }), updates.toggleRow));
    } else updates.el.prepend(updates.toggleRow); // a window.rig without isElectron: keep the switch by its line
  }
  // remote lane (D45): Settings › Mac › Remote, the browser remote (native Mac app only). SETTINGS2: its own subpage
  // (a static one: still searchable, and the 'remote' deep link of the request banner opens it); Mac shows one line
  if (hasRemote && panels.has('mac')) {
    const remoteLine = h('span.st-sub-sum', { 'data-testid': 'remote-summary', text: 'Off' });
    const remote = mountRemote({ ...macDeps, onRender: (info) => setText(remoteLine, remoteSummary(info)) });
    place('mac', h('section.st-section', { 'aria-label': 'Remote', 'data-section': 'remote-entry' },
      h('h2.st-h2', { text: 'Remote' }),
      subLink('mac', 'remote', 'Phone remote', remoteLine, 'settings-open-remote')));
    subs.define('mac', 'remote', { title: 'Phone remote', el: remote.el,
      opener: () => panels.get('mac').querySelector('[data-testid="settings-open-remote"]') });
    cleanups.push(() => remote.destroy());
  }
  // onboarding O9: the live resource line is a diagnostic, not a setting
  diag.append(mbResource);
  renderMbSets();

  // =============================================================================================================
  // Appearance › Theme (themes-setup; shared/themes.js). One card per pickable theme: name, Light/Dark, a 4-colour
  // strip (bg, panel, text, accent, hand-copied from the theme file). A radiogroup with a roving tabindex: arrows move
  // and select, like native radios. Selecting writes settings.theme; main.js applyTheme() does the rest.
  // =============================================================================================================
  const themeCards = pickableThemes().map((t) => h('button.st-theme', {
    type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: -1, 'data-theme-id': t.id,
    'data-testid': `theme-card-${t.id}`, title: `${t.name} (${t.mode === 'light' ? 'light' : 'dark'})`,
    on: { click: () => store.set('settings.theme', t.id) },
  },
  h('span.st-theme-strip', { 'aria-hidden': 'true' },
    ...['bg', 'panel', 'text', 'accent'].map((k) => {
      const sw = h('i');
      sw.style.background = t.swatch[k];
      return sw;
    })),
  h('span.st-theme-name', { text: t.name }),
  h('span.st-theme-tag', { text: t.mode === 'light' ? 'Light' : 'Dark' })));
  const themeGrid = h('div.st-themes', { role: 'radiogroup', 'aria-label': 'Theme', 'data-testid': 'setting-theme' },
    ...themeCards);
  const renderThemes = (s = S()) => {
    const cur = resolveThemeId(s.theme);
    let any = false;
    for (const c of themeCards) {
      const on = c.dataset.themeId === cur;
      any = any || on;
      c.setAttribute('aria-checked', String(on));
      c.classList.toggle('on', on);
      c.tabIndex = on ? 0 : -1;
    }
    if (!any && themeCards[0]) themeCards[0].tabIndex = 0; // current is a hidden ("coming") theme
  };
  settingBinds.push({ key: 'theme', apply: renderThemes });
  renderThemes();
  // v11-polish (OPTIONS §3.1 #5): Daylight's light switch, shown only while a Daylight theme is picked. Day / Stage
  // pick the sibling (settings.theme); Auto is per Mac (localStorage, OPTIONS §5) and follows the Mac's appearance.
  // main.js applies it (and forces Stage while Perform lock is on).
  const readAuto = () => {
    try {
      return localStorage.getItem(LIGHT_AUTO_KEY) === 'auto';
    } catch {
      return false;
    }
  };
  const writeAuto = (on) => {
    try {
      if (on) localStorage.setItem(LIGHT_AUTO_KEY, 'auto');
      else localStorage.removeItem(LIGHT_AUTO_KEY);
    } catch {
      /* storage blocked: Day / Stage still work */
    }
    document.dispatchEvent(new CustomEvent('rig-theme-light'));
  };
  const lightSeg = C.segmented({
    label: 'Light',
    options: [
      { value: 'day', label: 'Day', title: 'Paper and ink, for a bright room' },
      { value: 'stage', label: 'Stage', title: 'Dark, for a dark room' },
      { value: 'auto', label: 'Auto', title: os('Follows this Mac’s light or dark appearance') },
    ],
    onChange: (v) => {
      const sib = lightSiblings(S().theme);
      if (!sib) return;
      writeAuto(v === 'auto');
      if (v !== 'auto') store.set('settings.theme', v === 'day' ? sib.light : sib.dark);
    },
  });
  lightSeg.el.dataset.testid = 'setting-theme-light';
  comps.push(lightSeg);
  const lightRow = h('div.st-row.st-row-light', { hidden: true },
    h('div.st-label', {}, h('span', { text: 'Light' }),
      h('span.st-hint', { text: os('Auto follows this Mac. Lock always shows Stage.') })),
    h('div.st-control', {}, lightSeg.el));
  const renderLight = (s = S()) => {
    const sib = lightSiblings(s.theme);
    lightRow.hidden = !sib;
    if (!sib) return;
    lightSeg.set(readAuto() ? 'auto' : themeById(resolveThemeId(s.theme))?.mode === 'light' ? 'day' : 'stage');
  };
  settingBinds.push({ key: 'theme', apply: renderLight });
  listen(themeGrid, 'keydown', (e) => {
    const i = themeCards.indexOf(e.target);
    if (i < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const to = step ? (i + step + themeCards.length) % themeCards.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? themeCards.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation(); // ↑/↓ are the mod wheel on the computer keyboard
    themeCards[to].focus();
    themeCards[to].click();
  });
  // U-CVD (DECISIONS D32): settings.cvd, per device, absent = Off. main.js puts html.cvd-rg / .cvd-by, and styles.css
  // recolours every theme's instruments and numbers them. The row's data-keywords feed the v6 Settings search.
  const cvdSeg = C.segmented({
    label: 'Colour-blind colours',
    options: [
      { value: 'off', label: 'Off', title: 'The theme’s own instrument colours' },
      { value: 'rg', label: 'Red–green', title: 'For red–green colour blindness (deuteranopia, protanopia)' },
      { value: 'by', label: 'Blue–yellow', title: 'For blue–yellow colour blindness (tritanopia)' },
    ],
    onChange: (v) => store.set('settings.cvd', v === 'rg' || v === 'by' ? v : null),
  });
  cvdSeg.el.dataset.testid = 'setting-cvd';
  comps.push(cvdSeg);
  settingBinds.push({ key: 'cvd', apply: (s) => cvdSeg.set(s.cvd === 'rg' || s.cvd === 'by' ? s.cvd : 'off') });
  const cvdRow = row('Colour-blind colours', cvdSeg.el, 'Instrument colours that stay apart for that kind of colour '
    + 'blindness, with each instrument’s number on its range bar and name.');
  cvdRow.dataset.testid = 'setting-row-cvd';
  cvdRow.dataset.keywords = 'color blind colorblind colourblind daltonism deuteranopia protanopia tritanopia '
    + 'accessibility';
  const appearance = h('section.st-section.st-appearance', { 'aria-label': 'Appearance', 'data-section': 'appearance',
    'data-testid': 'settings-appearance' },
  h('h2.st-h2', { text: 'Appearance' }),
  h('div.st-row.st-row-themes', {},
    h('div.st-label', {}, h('span', { text: 'Theme' }),
      h('span.st-hint', { text: 'How the whole app looks. The sound doesn’t change.' })),
    h('div.st-control', {}, themeGrid)),
  lightRow,
  cvdRow);
  renderLight();
  panels.get('look').insertBefore(appearance, perfSection);

  // =============================================================================================================
  // Categories: selection, keyboard, deep links (open({section})), the remembered last category
  // =============================================================================================================
  const readLastCat = () => {
    try {
      return localStorage.getItem(LAST_CATEGORY_KEY);
    } catch {
      return null; // storage blocked: start at Sound
    }
  };
  const writeLastCat = (id) => {
    try {
      localStorage.setItem(LAST_CATEGORY_KEY, id);
    } catch {
      /* storage blocked: the choice lasts until the page reloads */
    }
  };
  let current = null;
  /**
   * Show one category. `remember`: a viewer's own pick (tab click / arrows), kept for the next open; deep links don't
   * overwrite it. `focus`: move focus to the tab (keyboard navigation).
   */
  function showCategory(id, { remember = false, focus = false } = {}) {
    const cat = tabs.has(id) ? id : cats[0].id;
    if (cat !== current) {
      if (subs.active()) subs.close({ focus: false }); // SETTINGS2: leaving the category leaves its subpage
      current = cat;
      for (const [k, t] of tabs) {
        const on = k === cat;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        t.classList.toggle('on', on);
        panels.get(k).hidden = !on;
      }
      body.scrollTop = 0;
      dialog.dataset.category = cat;
      // the strip (narrow layout) scrolls the chosen tab into view; the sidebar always shows them all
      const t = tabs.get(cat);
      if (nav.scrollWidth > nav.clientWidth + 1) {
        const left = t.offsetLeft - nav.offsetLeft;
        if (left < nav.scrollLeft || left + t.offsetWidth > nav.scrollLeft + nav.clientWidth) {
          nav.scrollLeft = Math.max(0, left - 16);
        }
      }
    }
    if (remember) writeLastCat(cat);
    if (focus) tabs.get(cat).focus();
    subs.sync();
    v6?.shown?.(cat, { remember, focus });
    if (cat === 'samples') showPacks();
    else packsView?.hidden();
    if (cat === 'plugins') showPlugins();
    else if (pluginsView) pluginsView.hidden(); // no change pushes while another category shows (PL4 review N9)
    return cat;
  }
  // PACKS (D100): "More sounds" loads the first time Sounds & Samples is shown, in the Mac app only (rig.plugins.catalog)
  function showPacks() {
    const p = globalThis.rig?.plugins;
    if (!p || typeof p.catalog !== 'function' || typeof p.installAvailable !== 'function') return;
    if (packsView) {
      packsView.shown();
      return;
    }
    packsLoading ||= import('./settings-packs.js').then((m) => {
      if (destroyed) return;
      packsView = m.mountPacks({ plugins: p, btn, library: () => store.get(), onSamples: () => renderSamples() });
      moreSounds.replaceChildren(packsView.el);
      cleanups.push(() => packsView.destroy());
      if (current === 'samples' && isOpen) packsView.shown();
    }, (err) => {
      packsLoading = null;
      console.warn('[settings] settings-packs.js could not load', err);
    });
  }
  // lane PL4: the Plugins category's module loads the first time the category is shown (never outside the Mac app)
  function showPlugins() {
    if (!hasPlugins) return;
    if (pluginsView) return pluginsView.shown();
    // SETTINGS2: with the v6 sidebar's layout, for a plugin page's "Tab in Perform's sidebar" (PANELS)
    pluginsLoading ||= Promise.all([import('./settings-plugins.js'),
      import('./v6/sidebar/sidebar.js').catch(() => null)]).then(([m, sb]) => {
      if (destroyed) return;
      // lane PL7: an integration's exports are learned like the Learn table's buttons (controller.learn)
      const learn = {
        start: (id) => (typeof controller.learn === 'function' ? controller.learn(id) : null),
        cancel: () => controller.cancelLearn?.(),
        clear: (id) => (typeof controller.clearLearn === 'function' ? controller.clearLearn(id)
          : store.setMidiLearn(id, null)),
        mapping: (id) => (store.get().settings.midiLearn || {})[id] || null,
        text: mappingText,
        // LAST28: every taught control of a plugin, the ones it no longer has too
        taught: (plugin) => Object.keys(store.get().settings.midiLearn || {}).filter((k) => k.startsWith(`plugin:${plugin}:`)),
        // only when a plugin mapping changed (the store notifies for every change, live levels included)
        subscribe: (cb) => {
          const key = () => JSON.stringify(Object.entries(store.get().settings.midiLearn || {})
            .filter(([k]) => k.startsWith('plugin:')));
          let last = key();
          let lastMl = store.get().settings.midiLearn;
          return store.subscribe(() => {
            // pl7-skeptic N4: the same midiLearn object (a live level, any other write) is no change
            const ml = store.get().settings.midiLearn;
            if (ml === lastMl) return;
            lastMl = ml;
            const k = key();
            if (k !== last) {
              last = k;
              cb();
            }
          });
        },
        messages: LEARN_MESSAGES,
        name: learnName, // pl7-skeptic S2: what a learn took (`replaced`) is named as the Learn table names it
      };
      // SETTINGS2: each plugin's page is a subpage of Plugins; ctx.pluginSidebarTab stands in for the sidebar's
      // layout (tests: the settings fixture has no Perform)
      const subpage = {
        open: (key, o) => (current === 'plugins' ? subs.open('plugins', key, o) : null),
        close: (o) => (subs.active()?.cat === 'plugins' ? subs.close(o) : false),
        active: () => (subs.active()?.cat === 'plugins' ? subs.active().key : null),
      };
      // SONGMAKE (2.5): the songs a plugin made, for its page
      const songs = {
        load: () => import('../plugin-songs.js'),
        list: (id) => store.get().songOrder.map((k) => store.get().songs[k]).filter((s) => s && s.plugin === id),
        setlistsOf: (id) => Object.values(store.get().setlists).filter((l) => l.songIds.includes(id)).length,
        remove: (m, id) => m.removePluginSong({ store, toast }, id),
        locked: () => !!store.get().settings.performLock,
        subscribe: (cb) => {
          let last = store.get();
          return store.subscribe((st) => {
            if (st.songs === last.songs && st.setlists === last.setlists) return;
            last = st;
            cb();
          });
        },
      };
      const sidebarTab = ctx.pluginSidebarTab
        || (sb ? m.sidebarTabOf(sb.sidebarLayout(), sb.prefsWithShown) : null);
      pluginsView = m.mountPlugins({ plugins: rig.plugins, h, btn, host: dialog, toast, learn, subpage, sidebarTab, songs,
        library: () => store.get(),
        // 2.14: what an update waits for on this page's side, and Perform's lock
        quietWhy: () => globalThis.__rigShell?.pluginQuietWhy?.() || [],
        locked: () => !!store.get().settings.performLock,
        onSummary: () => v6?.refresh?.() });
      place('plugins', pluginsView.el);
      if (current !== 'plugins' || !isOpen) pluginsView.hidden(); // left (or closed) while the module loaded
      else if (pendingPage) pluginsView.openPage(pendingPage, { focus: false });
      pendingPage = null;
      cleanups.push(() => pluginsView.destroy());
    }, (err) => {
      pluginsLoading = null;
      console.warn('[settings] settings-plugins.js could not load', err);
    });
  }
  // SETTINGS2: the Plugins line in the category list has a summary before Plugins was first shown (the module and
  // its change pushes stay lazy: one list() answer, nothing watched)
  function peekPlugins() {
    if (!hasPlugins || pluginsView || typeof rig.plugins.list !== 'function') return;
    // a dynamic import: no plugin code is fetched without rig.plugins (PL4: iPad, Chrome, an older host)
    const list = Promise.resolve().then(() => rig.plugins.list());
    Promise.all([import('../shared/plugin-summary.js'), list]).then(([m, r]) => {
      if (pluginsView || !r || r.error || !Array.isArray(r.plugins)) return;
      pluginsPeek = m.pluginsSummary({ plugins: r.plugins, paused: r.paused === true });
      v6?.refresh?.();
    }, () => {});
  }
  // SETTINGS2: a plugin's page by its id (a deep link); before the module has loaded, once it has
  let pendingPage = null;
  subs.provide('plugins', (id) => {
    if (pluginsView) {
      pluginsView.openPage(id, { focus: false });
      return true;
    }
    pendingPage = id;
    return hasPlugins;
  });
  listen(nav, 'keydown', (e) => {
    const ids = [...tabs.keys()];
    const i = ids.indexOf(e.target?.dataset?.cat);
    if (i < 0) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    const to = step ? (i + step + ids.length) % ids.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation(); // arrows are the mod wheel and previous / next song on the computer keyboard
    showCategory(ids[to], { remember: true, focus: true });
  });
  /** review: the narrow layout turns the list into a row (container query), so tell assistive tech which way. */
  const syncOrientation = () => {
    if (!isOpen) return;
    nav.setAttribute('aria-orientation', getComputedStyle(nav).flexDirection === 'row' ? 'horizontal' : 'vertical');
  };
  listen(window, 'resize', syncOrientation);
  /**
   * open({section}) → the category and the [data-section] it names: a category id, a data-section of the page (the
   * 1.x names: 'appearance', 'pads', 'backups', 'midi', …) or a SECTION_ALIASES name. Unknown → null.
   */
  function resolveSection(name) {
    if (!name || typeof name !== 'string') return null;
    // SETTINGS2: 'plugins/<id>': a category and one of its subpages
    const slash = name.indexOf('/');
    if (slash > 0 && tabs.has(name.slice(0, slash))) {
      return { cat: name.slice(0, slash), sec: null, page: name.slice(slash + 1) };
    }
    if (tabs.has(name)) return { cat: name, sec: null };
    if (name === 'mac') return { cat: macCat, sec: body.querySelector('[data-section="menubar"]') }; // Chrome: Look
    const key = /^[\w-]+$/.test(name) ? name : '';
    for (const n of [key, SECTION_ALIASES[key]]) {
      const sec = n && body.querySelector(`[data-section="${n}"]`);
      if (sec) return { cat: sec.closest('.st-panel').dataset.cat, sec };
    }
    return null;
  }
  /** open({section}): show its category, bring the section into view and focus its first control (Quick › Theme). */
  function revealSection(name, page = null) {
    const r = resolveSection(name);
    if (!r) return false;
    showCategory(r.cat);
    // SETTINGS2: a subpage named (open({page}) or 'cat/page'), or the static subpage the section sits in
    const sub = r.page || (typeof page === 'string' && page ? page : null) || (r.sec ? subs.keyOf(r.sec) : null);
    if (sub) subs.go(r.cat, sub);
    const sec = r.sec;
    if (!sec) return true;
    const adv = sec.closest('details.st-adv');
    if (adv) adv.open = true;
    if (sec.tagName === 'DETAILS') sec.open = true; // UI v6 U3: a section that is a disclosure (Song bank) opens
    setTimeout(() => {
      if (!isOpen) return;
      sec.scrollIntoView({ block: 'start' });
      const f = sec.querySelector('[role=radio][tabindex="0"]') || sec.querySelector('button, select, input');
      if (f) f.focus({ preventScroll: true });
      // review: a section with no control (About, Diagnostics) reached while open left focus on a now-hidden
      // control, i.e. on <body>; keep it in the dialog on that category's tab
      else if (!dialog.contains(document.activeElement)) tabs.get(r.cat)?.focus({ preventScroll: true });
    }, 0);
    return true;
  }

  // ---- status (latency, MIDI)
  if (typeof controller.onStatus === 'function') {
    cleanups.push(
      controller.onStatus((st) => {
        const ms = Number(st.latencyMs) || 0;
        setText(latencyInfo, ms ? `${Math.round(ms)} ms${ms > 40 ? ' — high' : ''}` : '');
        asleepNote.hidden = st.audio !== 'asleep'; // lowres2
        latencyInfo.classList.toggle('warn', ms > 40);
        latencyWarn.set({ latencyMs: ms, deviceId: S().outputDeviceId });
        const m = st.midi || {};
        // MIDIFB: the all-ports fallback is not "Connected" (the lamp, Start here and the toast agree)
        const listen = midiListen(m);
        setText(
          midiStatus,
          !m.available
            ? midiStatusText(m, isApp, nativeShell) // n0-skeptic F2: no site settings in either app
            : listen.state === 'listening'
              ? `No keyboard picked: listening on ${listen.label}. Plug a keyboard in (it connects by itself).`
              : m.connected
                ? `Connected: ${m.name}`
                : 'No keyboard connected — plug one in (it connects by itself), or play the computer keys A–;.',
        );
        midiStatus.classList.toggle('warn', listen.state !== 'keyboard');
        renderSound2(st);
      }),
    );
  }

  // ---- store → view
  cleanups.push(
    store.subscribe((state, paths) => {
      const keys = new Set();
      for (const p of paths) {
        if (p === 'settings') for (const b of settingBinds) keys.add(b.key);
        else if (p.startsWith('settings.')) keys.add(p.split('.')[1]);
      }
      if (!keys.size) return;
      for (const b of settingBinds) if (keys.has(b.key)) b.apply(state.settings);
    }),
  );

  // ---- open / close
  function open(opts = {}) {
    if (isOpen) {
      revealSection(opts && opts.section, opts && opts.page);
      return;
    }
    isOpen = true;
    prevFocus = document.activeElement;
    el.hidden = false;
    el.classList.add('open');
    for (const b of settingBinds) b.apply(S());
    refreshOutputs();
    populateMidi();
    populateClock();
    renderClickSettings();
    renderStats();
    renderAbout();
    renderSamples();
    renderPacks();
    restoreIdle();
    previousIdle();
    if (updates) updates.refresh();
    if (hotkeys) hotkeys.refresh();
    renderSound2();
    peekPlugins();
    const linked = revealSection(opts && opts.section, opts && opts.page);
    if (!linked) showCategory(readLastCat());
    subs.sync();
    v6?.opened?.(linked);
    syncOrientation();
    markDialog('settings', true);
    statsTimer = setInterval(renderStats, 1000);
    queueMicrotask(() => closeBtn.focus());
    el.dispatchEvent(new CustomEvent('settings-open'));
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    el.hidden = true;
    el.classList.remove('open');
    markDialog('settings', false);
    clearInterval(statsTimer);
    statsTimer = null;
    stopPedalTest();
    pedalIdle();
    if (gbImport) gbImport.close();
    subs.close({ focus: false }); // SETTINGS2: the next open starts on the category's own content
    subs.sync();
    packsView?.hidden();
    if (pluginsView) {
      pluginsView.close();
      pluginsView.hidden();
    }
    if (hotkeys) hotkeys.cancel();
    keyboards.stop();
    if (learningId) {
      learningId = null;
      if (typeof controller.cancelLearn === 'function') controller.cancelLearn();
      renderLearn();
    }
    // Under main.js (ctx.closeSettings present) the shell decides where focus goes: keyboard users get their
    // opener back, pointer users get nothing focused so Space = sustain (round2-ui #1). Standalone: restore here.
    const shellOwnsFocus = typeof ctx.closeSettings === 'function';
    const canRestore = prevFocus && prevFocus !== document.body && typeof prevFocus.focus === 'function' && prevFocus.isConnected;
    if (!shellOwnsFocus && canRestore) prevFocus.focus();
    else if (document.activeElement && dialog.contains(document.activeElement)) document.activeElement.blur();
    prevFocus = null;
    el.dispatchEvent(new CustomEvent('settings-close'));
  }

  // ---- UI v6 U6 (D64: always): views/v6/settings.js enhances this dialog once, at mount. One source of behaviour:
  // the v6 module moves and restyles these nodes, it never copies them. D64 (2.0.2): the classic Settings look (the
  // `?ui6=0` / __rig.setUiV6 off branch, which put everything back) is gone.
  const v6Api = {
    el, dialog, nav, body, closeBtn, tabs, panels, advs, cats, C,
    store, controller, midi, engine, rig, isElectron, nativeShell, isApp, shellBackups, ctx, toast,
    showCategory, revealSection, resolveSection, syncOrientation, isOpen: () => isOpen, current: () => current,
    nodes: {
      learnSection, perfSection, chartRow, songTapRow, guardRow, chipsRow, appearance, themeCards, themeGrid, lightRow, bankBox,
      outputSelect,
    },
    renderPacks, learnName: learnNameNow, mappingText,
    velLabel: (v) => (VEL_OPTS.find((o) => o.value === v) || VEL_OPTS[1]).label,
    latencyLabel: (v) => (LATENCY_OPTS.find((o) => o.value === v) || {}).label || '',
    about: () => aboutInfo, manualBackupAt: () => manualBackupAt,
    subpages: subs, // SETTINGS2: the search leaves a subpage, and a hit inside a static one opens it
    pluginsSummary: () => (pluginsView ? pluginsView.summary() || pluginsPeek : pluginsPeek),
  };
  function loadV6() {
    if (v6 || v6Loading) return;
    v6Loading = import('./v6/settings.js').then(async (mod) => {
      await mod.loadSettingsCss(); // never paint the v6 Settings unstyled
      v6Loading = null;
      if (destroyed || v6) {
        if (!v6) mod.unloadSettingsCss();
        return;
      }
      v6 = mod.enhanceSettings(v6Api);
    }).catch((err) => {
      v6Loading = null;
      document.querySelector('link[data-v6-settings-css]')?.remove();
      console.warn(`[settings] v6 Settings not available: ${err && err.message}`); // the unstyled dialog stays
    });
  }

  renderLearn();
  renderPadInfo();
  populateOutputs(S().outputDeviceId, false);
  populateMidi();
  // E2 (ui-v6 purity race): filled at build time like the MIDI input list. Before, it filled only on a midi 'devices'
  // event after this view subscribed (or on open), so a Settings built after MIDI answered kept an empty select
  populateClock();
  showCategory(readLastCat());
  loadV6();

  return {
    open,
    close,
    get isOpen() {
      return isOpen;
    },
    destroy() {
      close();
      destroyed = true;
      if (v6) {
        v6.destroy();
        v6 = null;
      }
      for (const c of cleanups.splice(0)) {
        try {
          c();
        } catch (err) {
          console.warn('[settings] cleanup failed', err);
        }
      }
      for (const c of comps) {
        try {
          c.destroy();
        } catch {
          /* ignore */
        }
      }
      for (const u of objectUrls) URL.revokeObjectURL(u);
      el.replaceChildren();
      el.classList.remove('st-host', 'open');
      delete el.__rigCtx;
    },
    /** The category on show ('sound', 'keyboards', …). */
    get category() {
      return current;
    },
    /** UI v6 U6: the v6 Settings (test hook); null until it has loaded. */
    get v6() {
      return v6;
    },
    /** SETTINGS2: the subpage on show ({cat, key, dynamic}) or null. */
    get subpage() {
      return subs.active();
    },
    /** SETTINGS2: back one level (as Esc / ‹ Back). */
    back: () => subs.close({ focus: true }),
    _debug: { startPedalTest, toggleLearn, renderSamples, showCategory, resolveSection, components: C.__source },
  };
}
