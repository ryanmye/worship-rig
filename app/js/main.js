// Worship Rig bootstrap (SPEC §13): store → engine → midi/recorder → controller → views.
// Also owns the top bar, view switching, the settings modal, toasts, the start overlay and first-run hints.
import { createStore } from './store.js';
import { FACTORY_SONGS } from './presets.js';
import { AudioEngine } from './engine/index.js';
import { MidiInput, midiListen } from './midi.js';
import { Recorder } from './recorder.js';
import { createController, engineLatency } from './controller.js';
import { h, setText, segmented, fader, meter, openOverlay, wakeMeters, meterClockStats } from './views/components/index.js';
import { guardKeyActivation } from './views/components/util.js';
import { warmThemeFonts, releaseWarmedFonts } from './views/components/themeFonts.js';
import { say, onVoiceChange } from './views/components/voice.js';
import {
  resolveThemeId, themeAttrs, THEME_MIRROR_KEY, effectiveThemeId, lightSiblings, LIGHT_AUTO_KEY,
} from './shared/themes.js';
import { mirrorShellSettings } from './shell-mirror.js';
import { updateToastFor } from './shared/update-toast.js';
import { isSetlistFile } from './shared/share-setlist.js'; // SHARE (D110)
import { FIXES as CHECK_FIXES } from './shared/check-set.js'; // CHECK (D111)
import { LATENCY_HIGH, audioLamp, midiLamp, readyLamp } from './lamps.js';
import { quietBlocks } from './shared/quiet-moment.js';
import { starterOffer, starterWrite, aModel, MODEL_CAVEAT } from './shared/keyboard-models.js';
import { sameCurve } from './shared/velocity-cal.js';
import { createQuickTimers } from './shared/quick-timers.js';
import { isWindows, opensOutputItself, os, shownPath } from './shared/platform.js';

const $ = (id) => document.getElementById(id);
const rig = globalThis.rig || null;
const isElectron = !!(rig && rig.isElectron);
// lane N0: the native 2.0 app (app/js/native-shell). MIDI there comes from CoreMIDI through the bridge: no browser
// permission prompt, so it gets the app's MIDI texts, not Chrome's
const nativeShell = !!(rig && rig.shell === 'native');
const appMidiText = isElectron || nativeShell;

// ------------------------------------------------------------------------------------------ toasts
const TOAST_MS = { info: 4500, ok: 4000, warn: 7000, error: 10000 };
const toastsEl = $('toasts');
const liveToasts = new Map(); // message → {el, timer, count, kind}
// round4-perform P8: when the stack is trimmed, the lowest severity goes first (an error outlives later infos)
const TOAST_RANK = { info: 0, ok: 0, warn: 1, error: 2 };

/**
 * Show a toast. Identical messages that are still visible are merged (×N).
 * @param {string} msg
 * @param {'info'|'ok'|'warn'|'error'} [kind='info']
 * @param {{ms?:number, action?:{label:string, run:()=>void}}} [opts]
 * @returns {{dismiss():void, up():boolean, update(msg:string):boolean}|null} a handle: `update` gives this toast, while it is still up, other
 *   words and its full time again (LAST28: one message for a plugin's songs); `dismiss` takes it down early (U7c-flake: a caller whose later result
 *   makes it untrue, as a song menu Delete retry after "Could not make a backup first"); null when nothing is shown
 */
function toast(msg, kind = 'info', opts = {}) {
  const text = String(msg ?? '').trim();
  if (!text || !toastsEl) return null;
  // only this toast: once it has gone, a later one with the same words is not taken down by an old handle
  const handle = (entry) => ({
    dismiss: () => (liveToasts.get(entry.text) === entry ? dismiss(entry.text) : undefined),
    up: () => liveToasts.get(entry.text) === entry,
    update: (words) => {
      const t = String(words ?? '').trim();
      if (!t || liveToasts.get(entry.text) !== entry || (t !== entry.text && liveToasts.has(t))) return false;
      liveToasts.delete(entry.text);
      entry.text = t;
      liveToasts.set(t, entry);
      setText(entry.el.querySelector('.toast-msg'), t);
      clearTimeout(entry.timer);
      entry.timer = arm(() => dismiss(entry.text));
      return true;
    },
  });
  const k = TOAST_MS[kind] ? kind : 'info';
  const ms = opts.ms ?? TOAST_MS[k];
  const arm = (fn) => (Number.isFinite(ms) && ms > 0 ? setTimeout(fn, ms) : null); // ms 0 / Infinity = stays
  const existing = liveToasts.get(text);
  if (existing) {
    existing.count += 1;
    setText(existing.countEl, `×${existing.count}`);
    clearTimeout(existing.timer);
    existing.timer = arm(() => dismiss(text));
    return handle(existing);
  }
  let entry = null;
  const countEl = h('span.toast-count');
  const el = h('div.toast', { role: k === 'error' ? 'alert' : 'status', class: k, 'data-kind': k }, h('span.toast-msg', { text }), countEl);
  if (opts.action && typeof opts.action.run === 'function') {
    const b = h('button.btn.toast-action', { type: 'button' }, opts.action.label || 'OK');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      opts.action.run();
      dismiss(entry.text);
    });
    el.insertBefore(b, countEl);
  }
  entry = { text, el, countEl, count: 1, kind: k, timer: arm(() => dismiss(entry.text)) };
  liveToasts.set(text, entry);
  placeToasts();
  toastsEl.append(el);
  // keep the stack short on stage: drop the oldest of the lowest severity (Map order = oldest first). U7CFIX Q7:
  // never the toast just added (two 7 s warnings up, an ok "Deleted …" with its backup hint went the moment it came)
  while (liveToasts.size > 2) {
    let victim = null;
    let rank = Infinity;
    for (const [t, e] of liveToasts) {
      if (e === entry) continue;
      const r = TOAST_RANK[e.kind] ?? 0;
      if (r < rank) [victim, rank] = [t, r];
    }
    dismiss(victim);
  }
  return handle(entry);
}
/**
 * UI-13: the toasts sit over the keyboard of the view that shows (the v6 bottom row's keys, Perform's or Edit's), so
 * they never cover the sidebar's Setlist (Up next / GO), PANIC or Lock; bottom right they covered the Setlist's GO and,
 * in iPad portrait, the sidebar tabs. They stay click-through (only an action button takes a tap), so the on-screen
 * keys still play under them. Without a visible keyboard the stylesheet's place (bottom left) holds.
 */
function placeToasts() {
  if (!toastsEl) return;
  const keys = [...document.querySelectorAll('#view-perform .v6-bottom .v6-keys, #view-edit .v6-bottom .v6-keys')]
    .find((k) => !k.closest('[hidden]') && k.getClientRects().length > 0);
  const st = toastsEl.style;
  if (!keys) {
    for (const p of ['left', 'bottom', 'width', 'min-width']) st.removeProperty(p);
    return;
  }
  const r = keys.getBoundingClientRect();
  st.left = `${Math.round(r.left + 10)}px`;
  st.bottom = `${Math.max(8, Math.round(window.innerHeight - r.bottom + 10))}px`;
  st.width = `${Math.round(Math.max(240, Math.min(400, r.width - 20)))}px`;
  st.minWidth = '0';
}
window.addEventListener('resize', () => {
  if (liveToasts.size) placeToasts();
});
function dismiss(text) {
  const e = liveToasts.get(text);
  if (!e) return;
  liveToasts.delete(text);
  clearTimeout(e.timer);
  e.el.classList.add('leaving');
  setTimeout(() => e.el.remove(), 220);
}

/**
 * Stage copy: raw engine/browser wording → plain sentences (UX copy pass). The raw text goes to the console.
 * @returns {{text:string, kind?:string, once?:boolean}|null} null = don't show
 */
const shownOnce = new Set();
function plainMessage(raw) {
  const m = String(raw ?? '').trim();
  if (!m) return null;
  // onboarding O7: plugging in doesn't stop the display sleeping; say what does
  if (/wake ?lock/i.test(m)) return { text: 'The screen may dim or sleep during long songs. For the service, set the display to stay on.', kind: 'info', once: true };
  if (/AudioContext|audio ?context/i.test(m) && /suspend|interrupt|closed|not allowed/i.test(m)) return { text: 'Audio stopped — click “Restart sound”.', kind: 'warn' };
  if (/CC ?64/i.test(m)) return { text: m.replace(/CC ?64/gi, 'the sustain pedal') };
  if (/CC ?7\b/i.test(m)) return { text: m.replace(/CC ?7\b/gi, 'the volume knob') };
  if (/CC ?11\b/i.test(m)) return { text: m.replace(/CC ?11\b/gi, 'the expression pedal') };
  if (/^engine\.[\w.]+(\(\))? (failed|not available)/.test(m)) return { text: 'Something in the sound engine went wrong. If the sound seems wrong, press PANIC; if that doesn’t help, reload.', kind: 'warn', once: true };
  return { text: m };
}
function plainToast(raw, kind = 'warn', opts = {}) {
  const p = plainMessage(raw);
  if (!p) return;
  if (p.text !== String(raw).trim()) console.warn('[ui]', raw);
  if (p.once) {
    if (shownOnce.has(p.text)) return;
    shownOnce.add(p.text);
  }
  toast(p.text, p.kind || kind, opts);
}

// ------------------------------------------------------------------------------------------ core objects
function storageAdapter() {
  try {
    const ls = globalThis.localStorage;
    ls.setItem('__rig_probe__', '1');
    ls.removeItem('__rig_probe__');
    return ls;
  } catch {
    return undefined; // store falls back to memory
  }
}

const store = createStore({ storage: storageAdapter() });
store.seedFactory(FACTORY_SONGS); // no-op once seeded
const engine = new AudioEngine({ latency: engineLatency(store.get().settings) });
const midi = new MidiInput();
const recorder = new Recorder({ engine, rig });
// FULLER (D82): on time also while the window is hidden, by the Mac's own clock (RigPageClock.swift); elsewhere the page's timers
const quick = rig?.platform === 'macos' && typeof globalThis.__rigShell?.call === 'function' ? createQuickTimers({
  hidden: () => document.visibilityState === 'hidden',
  ask: (on) => {
    Promise.resolve(globalThis.__rigShell.call('pageClock', { on })).catch(() => {});
  },
}) : undefined;
if (quick) {
  globalThis.__rigShell.pageClockTick = () => quick.tick();
  document.addEventListener('visibilitychange', () => quick.visibility());
}
const controller = createController({ store, engine, midi, recorder, rig, quick });

// ------------------------------------------------------------------------------------------ theme (themes-setup)
// app/themes/boot.js already set html/body[data-theme|data-mode] and linked #theme-css from the localStorage mirror
// before first paint. Here the store wins: settings.theme (absent = default) is applied at boot and on every change,
// and the mirror follows it. A switch loads the new sheet disabled (media="not all") at the end of <head>, warms its
// fonts, then enables it, drops the old one and flips the attributes in one task: the page shows the old theme or the
// new one, never an unstyled frame (test/phase2/themes).
let themeSeq = 0;
let themeApplied = null;
let themePending = Promise.resolve();
function setThemeAttrs(a) {
  const html = document.documentElement;
  html.dataset.theme = a.html.theme;
  html.dataset.mode = a.html.mode;
  html.style.colorScheme = a.colorScheme;
  if (document.body) {
    document.body.dataset.theme = a.body.theme;
    document.body.dataset.mode = a.body.mode;
  }
}
/**
 * Switch the page to theme `id` (unknown → default). Resolves once the new look is showing.
 * @param {string} id
 * @returns {Promise<string>} the applied id
 */
async function applyTheme(id) {
  const tid = resolveThemeId(id);
  const a = themeAttrs(tid);
  const seq = ++themeSeq;
  try {
    localStorage.setItem(THEME_MIRROR_KEY, tid);
  } catch {
    /* storage blocked: boot falls back to the default, then this corrects it */
  }
  themeApplied = tid;
  const cur = document.getElementById('theme-css');
  const curHref = cur ? cur.getAttribute('href') : null;
  if (curHref === a.css || (!a.css && !cur)) {
    setThemeAttrs(a); // same file (Daylight Stage ↔ Day) or Classic → Classic: attributes only
    return tid;
  }
  if (!a.css) {
    cur.remove();
    setThemeAttrs(a);
    return tid;
  }
  for (const n of document.head.querySelectorAll('link[data-theme-next]')) n.remove(); // an earlier, overtaken switch
  const next = document.createElement('link');
  next.rel = 'stylesheet';
  next.media = 'not all';
  next.dataset.themeNext = tid;
  const loaded = new Promise((res) => {
    next.addEventListener('load', () => res(true), { once: true });
    next.addEventListener('error', () => res(false), { once: true });
  });
  next.href = a.css;
  document.head.append(next);
  const ok = await loaded;
  // T1/T2 (themes-critic): the copies carry every descriptor (metric overrides, unicode-range) and are deleted once
  // the enabled sheet's own faces are loaded, so a runtime switch renders exactly like a fresh boot
  const faces = ok ? await warmThemeFonts(next.sheet) : [];
  if (seq !== themeSeq || !ok) {
    next.remove();
    await releaseWarmedFonts(faces);
    if (!ok) console.warn('[ui] theme stylesheet failed to load:', a.css);
    return themeApplied;
  }
  next.removeAttribute('media');
  delete next.dataset.themeNext;
  cur?.remove();
  next.id = 'theme-css';
  setThemeAttrs(a);
  await releaseWarmedFonts(faces);
  return tid;
}
// v11-polish (OPTIONS §3.1 #4/#5): a theme with a light switch (Daylight) shows Stage while locked and, with the
// per-Mac Auto flag, follows the Mac's appearance. Siblings share a file, so either flip is an instant attribute change (a
// PANIC tap can't land in a crossfade). Other themes: effectiveThemeId returns the stored id.
const osLight = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : null;
function lightAuto() {
  try {
    return localStorage.getItem(LIGHT_AUTO_KEY) === 'auto';
  } catch {
    return false;
  }
}
function shownThemeId(state) {
  return effectiveThemeId(state.settings.theme, {
    locked: !!state.settings.performLock, auto: lightAuto(), osLight: !!osLight?.matches,
  });
}
function onThemeSetting(state) {
  const tid = shownThemeId(state);
  if (tid === themeApplied) return;
  themePending = applyTheme(tid);
}
store.subscribe(onThemeSetting);
// the Auto flag (Settings › Appearance › Light) and the Mac's appearance only matter for a theme with the switch
const onLight = () => {
  if (lightSiblings(store.get().settings.theme)) onThemeSetting(store.get());
};
osLight?.addEventListener?.('change', onLight);
document.addEventListener('rig-theme-light', onLight);
// boot reconcile: the store wins over the mirror boot.js read (e.g. a library imported in another window)
if (document.documentElement.dataset.theme === shownThemeId(store.get())) {
  themeApplied = document.documentElement.dataset.theme;
  try {
    localStorage.setItem(THEME_MIRROR_KEY, themeApplied);
  } catch {
    /* storage blocked */
  }
}
onThemeSetting(store.get());
// Quick › This Mac › Theme asks for Settings › Appearance with a DOM event (quickSheet has no ctx)
document.addEventListener('rig-open-settings', (e) => openSettings({ section: e.detail?.section }));

// ------------------------------------------------------------------------------------------ views
const els = {
  perform: $('view-perform'),
  edit: $('view-edit'),
  settings: $('view-settings'),
  overlay: $('overlay-start'),
};
let editView = null;
let settingsView = null;
let settingsOpen = false;
let lastFocus = null;
let lastFocusKb = false; // was the opener keyboard-focused (:focus-visible) when Settings opened

const locked = () => !!store.get().settings.performLock;
// TOUCH3 / TOUCH3B (D51, D60): the starter-curve offers shown in this page, the ones still on screen, and whether
// Perform is what's on screen (Settings is a modal over it: while it's open, Perform isn't showing). See
// offerKeyboardModels.
const modelOffersShown = new Set();
const modelOfferToasts = new Set();
const MODEL_OFFER_SEEN_MS = 2000;
const performShowing = () => !settingsOpen && store.get().settings.view !== 'edit';
// onboarding O13: Edit and ⚙ are disabled under Perform lock, and a disabled button gets no click; Chromium still
// sends pointerdown, so a tap on one says why instead of doing nothing
const LOCKED_TAP_TEXT = 'Perform lock is on — hold Lock to unlock, then edit.';
/** U7CFIX Q7: every lock warning toast (here and in the views) starts with these words. */
const LOCK_TOAST_PREFIX = 'Perform lock is on';
document.addEventListener('pointerdown', (e) => {
  if (!locked()) return;
  const b = e.target?.closest?.('button:disabled');
  if (b && (b.id === 'btn-settings' || b.closest('#view-switch'))) toast(LOCKED_TAP_TEXT, 'info', { ms: 3000 });
}, true);

/**
 * Switch view. `opts.block` (+ `opts.focus`) selects an Edit block when switching to Edit, e.g. Perform's empty-slot
 * "+" → {block: 'slot:2', focus: 'instrument'} (H-v2 Edit selection model, views/edit/CONTRACT.md §2).
 */
function setView(name, opts = {}) {
  if (name === 'settings') return openSettings();
  if (name !== 'perform' && name !== 'edit') return false;
  if (name === 'edit' && locked()) {
    toast('Perform lock is on — unlock it to edit.', 'warn');
    return false;
  }
  store.set('settings.view', name);
  applyView(name);
  if (name === 'edit' && opts && opts.block) {
    const { block, ...rest } = opts;
    editView?.editState?.select?.(block, rest);
  }
  return true;
}

function applyView(name) {
  const v = name === 'edit' ? 'edit' : 'perform';
  els.perform.hidden = v !== 'perform';
  els.edit.hidden = v !== 'edit';
  document.body.dataset.view = v;
  viewSwitch.set(v);
  if (performShowing()) hideModelOffers(); // TOUCH3B (D60)
  if (liveToasts.size) placeToasts(); // UI-13: over the keyboard of the view that shows now
}

function openSettings(opts = {}) {
  // UI v6 U7a (D17): the Song bank is the browser over the v6 stage, not the list in Settings (Edit v6's Song bank…,
  // the 'rig-open-settings' event); Settings' list only while the v6 Perform has not mounted
  if (opts && opts.section === 'bank' && typeof performView?.openBank === 'function') {
    return openBank(opts);
  }
  // round4-perform P4: an unfolded banner strip ("Open Settings" is one of its actions) must not stay over the modal
  setBstripOpen(false);
  if (locked()) {
    toast('Perform lock is on — unlock it to open Settings.', 'warn');
    return false;
  }
  if (!settingsOpen) {
    settingsOpen = true;
    lastFocus = document.activeElement;
    // round2-ui #1: remember *now* whether the opener was keyboard-focused; by close time settings.js or the
    // pointer-click blur has changed that, and a pointer user must come back to nothing focused (Space = sustain).
    lastFocusKb = !!lastFocus?.matches?.(':focus-visible');
    els.settings.hidden = false;
    document.body.classList.add('settings-open');
    try {
      settingsView?.open?.(opts);
    } catch (err) {
      console.warn('[ui] settings open failed', err);
    }
    offerKeyboardModels(); // TOUCH3B (D60): a starter-curve offer that waited out Perform comes now
    queueMicrotask(() => {
      // not Settings' own fence (settings.js, REAL22), which stands first and sends the focus on to the last button of the
      // page: Settings opened scrolled down to it
      const f = els.settings.querySelector('[autofocus], button, [href], input, select, textarea, '
        + '[tabindex]:not([tabindex="-1"]):not(.st-fence)');
      if (f && typeof f.focus === 'function') f.focus({ preventScroll: true });
    });
  } else if (opts && opts.section) {
    try {
      settingsView?.open?.(opts);
    } catch (err) {
      console.warn('[ui] settings open failed', err);
    }
  }
  $('btn-settings').setAttribute('aria-expanded', 'true');
  return true;
}

/**
 * UI v6 U7a (D17): open the Song bank browser over the v6 stage, closing Settings and leaving Edit first. Before
 * the v6 Perform has mounted: the Song bank list in Settings.
 * @param {{mode?:'bank'|'library', focus?:boolean}} [opts]
 * @returns {boolean}
 */
function openBank(opts = {}) {
  if (typeof performView?.openBank !== 'function') return openSettings({ section: 'bank' });
  closeSettings();
  if (store.get().settings.view !== 'perform' && !setView('perform')) return false;
  performView.openBank({ mode: opts.mode, focus: !!opts.focus });
  return true;
}

function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  els.settings.hidden = true;
  document.body.classList.remove('settings-open');
  $('btn-settings').setAttribute('aria-expanded', 'false');
  try {
    settingsView?.close?.();
  } catch (err) {
    console.warn('[ui] settings close failed', err);
  }
  if (performShowing()) hideModelOffers(); // TOUCH3B (D60)
  const f = lastFocus;
  const kb = lastFocusKb;
  lastFocus = null;
  lastFocusKb = false;
  // return focus only to keyboard users' targets; pointer users get nothing focused (Space = sustain)
  if (kb && f && f !== document.body && typeof f.focus === 'function' && document.contains(f)) f.focus({ preventScroll: true });
  else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
}

// quickButton: the top-bar Quick button; Perform owns the sheet it opens (H-v2 quick.png).
// getBaseline: Perform's Revert snapshot (views/v6/perform.js savedSnapshot), so Edit's changed dots count against the same
// song state as Perform's Revert (views/edit/CONTRACT.md §3.6). performView is assigned below; Edit mounts later.
const ctx = {
  store, controller, engine, midi, recorder, rig, isElectron, toast, openSettings, closeSettings, setView, openBank,
  quickButton: $('btn-quick'),
  getBaseline: () => {
    try {
      return performView?.savedSnapshot ?? null;
    } catch {
      return null; // before the v6 Perform mounted
    }
  },
};
// CHECK (D111): "Ready for Sunday?", from the set's list, the Start here card and the lamps in the top bar
ctx.check = {
  open() {
    closeSettings();
    import('./views/v6/check.js').then((m) => m.checkDialog(ctx, {
      read: () => controller.readyCheck(), heard: () => controller.heardSoFar(), onHeard: controller.onHeard,
      onStatus: (fn) => controller.onStatus(() => fn()),
      device: rig?.platform === 'ipados' ? 'iPad' : isWindows(rig) ? 'PC' : nativeShell || isElectron ? 'Mac' : 'computer',
      fix: fixCheck,
    }), (err) => console.warn('[ui] the check could not load', err));
  },
};
/** What a finding's button does here: the right place in Settings, or the song with the right module open (it plays then). */
async function fixCheck(id, songId) {
  const f = CHECK_FIXES[id];
  if (!f || locked()) return;
  if (id === 'restart') await controller.restartAudio();
  else if (f.section) openSettings({ section: f.section });
  else if (songId) {
    if (!setView('perform')) return;
    await controller.selectSong(songId);
    if (f.module) performView?.sidebar?.open(f.module);
  }
}
for (const id of ['midi-status', 'audio-status', 'ready-status']) {
  $(id).addEventListener('click', () => ctx.check.open());
  $(id).style.cursor = 'pointer';
}
// SHARE (D110): a setlist for somebody else, out and in. The dialogs and the rules are loaded on the first use.
let sharing = null;
const loadSharing = () => {
  sharing ||= Promise.all([import('./share-setlist.js'), import('./views/v6/share.js')]).then(([m, dialogs]) => ({
    dialogs,
    ctx: { ...ctx, share: m.createShareSetlist({ store, instruments: () => engine.listInstruments?.() || [],
      pads: () => (engine.drone?.files?.size || 0) > 0 }) },
  })).catch((err) => {
    sharing = null;
    console.warn('[ui] sharing could not load', err);
    toast('That didn’t open. Try again.', 'error');
    return null;
  });
  return sharing;
};
ctx.share = {
  /** "Share setlist…" @param {string} id */
  send: (id) => void loadSharing().then((s) => s?.dialogs.shareDialog(s.ctx, id)),
  /** @param {string} text a file's @returns {boolean} it is a shared setlist: its dialog opens (as soon as the sounds are known) */
  receive(text) {
    if (!isSetlistFile(text)) return false;
    closeSettings();
    Promise.all([loadSharing(), started]).then(([s]) => s?.dialogs.receiveDialog(s.ctx, text));
    return true;
  },
  async receiveFile(file) {
    const text = file.size <= 16 * 1024 * 1024 ? await file.text().catch(() => '') : '';
    if (!ctx.share.receive(text)) {
      toast('Only a setlist can be dropped here. For a library or a song use Settings › Import….', 'warn');
    }
  },
};
// LEVELS (D112): songs of a set equally loud. Loaded on the first use.
ctx.levels = {
  can: () => controller.canMeasureLoudness(),
  /** "Even out this set…" @param {string} id */
  async open(id) {
    try {
      const [m, dialog] = await Promise.all([import('./even-out.js'), import('./views/v6/even-out.js')]);
      dialog.evenOutDialog({ ...ctx, even: m.createEvenOut({ store, controller }) }, id);
    } catch (err) {
      console.warn('[ui] evening out could not load', err);
      toast('That didn’t open. Try again.', 'error');
    }
  },
};
// REMOTE-FULL §4.8 (R5; §9 step 2): the Mac's Revert snapshot as remote-host takes it (createRemoteHost({baseline:
// ctx.macBaseline}), wired with the rest of the native remote in step 8): the mounted Perform's savedSnapshot, a change
// whenever the v6 Perform takes a new one (ctx.onBaselineChange) or mounts, and that Perform's Revert. So
// ctl.baseline {id, rev} is exactly the snapshot behind the Mac's own "n changed". Not ctx.baseline: that one is the
// remote's (a v6 Perform given it uses it instead of its own).
const baselineSubs = new Set();
ctx.onBaselineChange = () => {
  for (const cb of [...baselineSubs]) {
    try {
      cb();
    } catch (err) {
      console.warn('[ui] baseline listener failed', err);
    }
  }
};
ctx.macBaseline = {
  get() {
    const s = ctx.getBaseline();
    return s && typeof s.id === 'string' ? { id: s.id, song: s } : null;
  },
  onChange(cb) {
    baselineSubs.add(cb);
    return () => baselineSubs.delete(cb);
  },
  revert: () => (typeof performView?.revert === 'function' ? performView.revert() : false),
};

// ------------------------------------------------------------------------------------------ top bar
const viewSwitch = segmented({
  label: 'View',
  options: [
    { value: 'perform', label: 'Perform' },
    { value: 'edit', label: 'Edit' },
  ],
  value: 'perform',
  onChange: (v) => {
    if (!setView(v)) viewSwitch.set(store.get().settings.view);
  },
});
viewSwitch.el.dataset.testid = 'view-switch';
$('view-switch').append(viewSwitch.el);

$('btn-settings').addEventListener('click', () => (settingsOpen ? closeSettings() : openSettings()));
$('btn-settings').setAttribute('aria-expanded', 'false');
$('btn-settings').setAttribute('aria-controls', 'view-settings');

const master = fader({
  path: 'master.volume',
  label: 'Master',
  compact: true,
  relative: true, // a tap never jumps the whole-house volume (UX S7/B2)
  resetOnDoubleClick: false,
  color: 'var(--text)',
  onChange: (v) => store.set('master.volume', v),
});
master.el.dataset.testid = 'master-fader';
$('master-mount').append(master.el);

// UI-20: on a touch screen the top bar leaves the master a short track (110–210 px, it was 37–67), too short to set
// with a finger (relative drag). A tap on it (no drag) opens a large master slider under it; the small
// one stays live and both write master.volume. Mouse and wide tracks keep the small fader only.
const coarseMq = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;
const POP_BELOW_PX = 240; // TOPBAR: the track is up to 210 px long now; still short for a whole-house volume under a finger
let masterPop = null; // {el, fader, close}
function closeMasterPop() {
  masterPop?.close();
}
function openMasterPop() {
  if (masterPop || master.input.disabled) return;
  const big = fader({
    path: 'master.volume',
    label: 'Master',
    relative: true,
    resetOnDoubleClick: false,
    color: 'var(--text)',
    onChange: (v) => store.set('master.volume', v),
  });
  big.el.dataset.testid = 'master-pop-fader';
  big.set(master.get());
  const done = h('button.btn.master-pop-x', { type: 'button', text: 'Done', 'data-testid': 'master-pop-done' });
  const el = h('div.master-pop', { role: 'dialog', 'aria-label': 'Master volume', 'data-testid': 'master-pop' },
    big.el, done);
  document.body.append(el);
  const r = master.el.getBoundingClientRect();
  el.style.top = `${Math.round(r.bottom + 8)}px`;
  el.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
  master.el.classList.add('popped');
  const closeOv = openOverlay({
    el,
    anchors: [master.el],
    onClose: () => {
      big.destroy();
      el.remove();
      master.el.classList.remove('popped');
      masterPop = null;
    },
  });
  masterPop = { el, fader: big, close: closeOv };
  done.addEventListener('click', () => closeOv());
  big.input.focus({ preventScroll: true });
}
{
  let down = null;
  master.el.addEventListener('pointerdown', (e) => {
    down = e.target === master.input ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
  });
  master.el.addEventListener('pointerup', (e) => {
    const d = down;
    down = null;
    if (!d || !coarseMq?.matches || master.input.getBoundingClientRect().width >= POP_BELOW_PX) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 600) return;
    if (masterPop) closeMasterPop();
    else openMasterPop();
  });
}
$('meter-mount').append(meter({ engine, compact: true, label: 'Output level' }).el);

// ------------------------------------------------------------------------------------------ banners
// Under the top bar (UX B1). Stalled sound keeps its full-width banner (index.html; brief, and it has the one action
// that matters). The persistent ones (second window, library not saving, newer library) share ONE 32 px strip
// (polish-2A, ux-round2 L2: 58–66 px each took the faders' throw for a whole service): the most urgent message on one
// line with its buttons, "+N" when there are more, and a chevron that drops the full texts over the stage (never
// taller in the layout). Esc or a tap outside folds it back.
const bannersEl = $('banners');
const BANNER_RANK = { danger: 0, warn: 1, info: 2 };
const bstripList = h('div.bstrip-list');
const bstripCount = h('span.bstrip-count');
const bstripMore = h(
  'button.bstrip-more',
  {
    type: 'button', 'aria-expanded': 'false', 'aria-label': 'Show the whole message', title: 'Show the whole message',
    'data-testid': 'banner-expand',
  },
  bstripCount,
  h('span.bstrip-chev', { 'aria-hidden': 'true', text: '▾' }),
);
const bstrip = h('div.bstrip', { hidden: true, 'data-testid': 'banner-strip' }, bstripList, bstripMore);
bannersEl.append(bstrip);
let closeBstrip = null;
function setBstripOpen(open) {
  if (!open) return closeBstrip?.('api');
  if (closeBstrip) return;
  bstrip.classList.add('open');
  bstripMore.setAttribute('aria-expanded', 'true');
  closeBstrip = openOverlay({
    el: bstripList,
    anchors: [bstripMore],
    group: 'banners',
    onClose: () => {
      bstrip.classList.remove('open');
      bstripMore.setAttribute('aria-expanded', 'false');
      closeBstrip = null;
    },
  });
}
bstripMore.addEventListener('click', () => setBstripOpen(!closeBstrip));
function layoutBstrip() {
  const items = [...banners.values()].sort((a, b) => a.rank - b.rank || a.order - b.order);
  items.forEach((b, i) => {
    if (bstripList.children[i] !== b.el) bstripList.insertBefore(b.el, bstripList.children[i] || null);
  });
  const n = items.length;
  bstrip.hidden = n === 0;
  bstrip.dataset.kind = n ? items[0].kind : '';
  setText(bstripCount, n > 1 ? `+${n - 1}` : '');
  bstripMore.setAttribute('aria-label', n > 1 ? `Show all ${n} messages` : 'Show the whole message');
  if (!n) setBstripOpen(false);
}
let bannerOrder = 0;
const audioBanner = $('audio-banner');
const restartBtn = $('btn-restart-audio');
restartBtn.addEventListener('click', () => {
  setText(audioBanner.querySelector('.banner-msg'), 'Restarting sound…');
  restartBtn.disabled = true;
  Promise.resolve(controller.restartAudio()).finally(() => {
    restartBtn.disabled = false;
  });
});
const banners = new Map(); // id → {el, sig, kind, rank, order}
/**
 * Show / update / hide a persistent banner (one line of the shared strip).
 * @param {string} id
 * @param {null|{text:string, short?:string, kind?:'danger'|'warn'|'info',
 *   actions?:Array<{label:string, run:()=>void, testid?:string}>}} b
 *   short: the words the folded strip shows (the full text shows when it is unfolded, and as the tooltip)
 */
function setBanner(id, b) {
  const cur = banners.get(id);
  if (!b) {
    if (cur) {
      cur.el.remove();
      banners.delete(id);
      layoutBstrip();
      layoutBanners();
    }
    return;
  }
  const kind = b.kind || 'warn';
  const sig = `${kind}|${b.text}|${b.short || ''}|${(b.actions || []).map((a) => a.label).join(',')}`;
  if (cur && cur.sig === sig) return;
  const msg = h('span.banner-msg', { text: b.text });
  const short = b.short ? h('span.banner-short', { text: b.short, 'aria-hidden': 'true' }) : null;
  const el = h(
    `div.banner.${kind}`,
    {
      role: kind === 'danger' ? 'alert' : 'status', 'data-testid': `banner-${id}`, title: b.text,
      class: short ? 'has-short' : '',
    },
    h('span.banner-dot', { 'aria-hidden': 'true' }),
    short,
    msg,
  );
  for (const a of b.actions || []) {
    const btn = h('button.btn.banner-btn', { type: 'button', 'data-testid': a.testid || null }, a.label);
    btn.addEventListener('click', () => a.run(btn));
    el.append(btn);
  }
  if (cur) cur.el.replaceWith(el);
  banners.set(id, { el, sig, kind, rank: BANNER_RANK[kind] ?? 1, order: cur ? cur.order : ++bannerOrder });
  layoutBstrip();
  layoutBanners();
}
function layoutBanners() {
  requestAnimationFrame(() => document.documentElement.style.setProperty('--banner-h', `${bannersEl.offsetHeight}px`));
}
/** The apps start the sound by themselves as soon as there is an output, so there the banner says what to plug in. */
const noOutput = () => opensOutputItself(rig) && engine.ctx?.state === 'closed';
const stoppedText = () => (noOutput() ? 'No sound output. Plug in headphones or an interface, or turn one on in '
  + `${isWindows(rig) ? 'Windows’ sound settings' : 'System Settings › Sound'}. The sound starts by itself then.`
  : say('audioStopped'));
function setAudioBanner(state) {
  const on = state === 'stalled' || state === 'restarting';
  if (on === !audioBanner.hidden && !on) return;
  audioBanner.hidden = !on;
  if (state === 'stalled') {
    setText(audioBanner.querySelector('.banner-msg'), stoppedText());
    restartBtn.disabled = false;
  } else if (state === 'restarting') setText(audioBanner.querySelector('.banner-msg'), 'Restarting sound…');
  layoutBanners();
}
let libraryOfferDismissed = false;
function renderStatusBanners(s) {
  setAudioBanner(s.audio);
  setBanner(
    'instance',
    s.instance === 'secondary'
      ? { kind: 'warn', short: 'Another Worship Rig window is open — this one is muted',
        text: s.instanceMessage
          || 'Worship Rig is already open in another window. This one is muted and read-only — '
          + 'close it and use the other window.' }
      : null,
  );
  const lib = s.library || {};
  let libBanner = null;
  if (s.instance !== 'secondary' && lib.readOnly) {
    libBanner = {
      kind: 'danger',
      short: 'Changes are NOT being saved',
      text: lib.readOnlyReason === 'backup-failed' ? 'Your saved library could not be read or backed up, so changes are NOT being saved. Export it from Settings before you edit.' : 'Changes are not being saved right now.',
      actions: locked() ? [] : [{ label: 'Open Settings', run: () => openSettings({ section: 'backups' }) }],
    };
  } else if (lib.persistError) {
    libBanner = {
      kind: 'warn',
      short: 'Latest changes not saved yet — retrying',
      text: 'Your latest changes could not be saved yet — retrying. To be safe, export the library from Settings.',
      actions: locked() ? [] : [{ label: 'Open Settings', run: () => openSettings({ section: 'backups' }) }],
    };
  }
  setBanner('library', libBanner);
  const other = s.otherLibrary;
  if (other && other.path && !libraryOfferDismissed) {
    const when = other.savedAt ? new Date(other.savedAt).toLocaleString() : 'recently';
    const actions = [];
    // round4-perform P6: replacing the whole library is withheld under Perform lock (as "Open Settings" is); the offer
    // keeps "Not now", and the button comes back on the next status tick after unlocking
    if (typeof controller.importLatestBackup === 'function' && !locked()) {
      actions.push({
        label: 'Use that library',
        testid: 'import-latest-backup',
        run: async (b) => {
          b.disabled = true;
          const r = await controller.importLatestBackup();
          if (r && r.ok) {
            toast('The newer library was loaded. Your previous one was backed up first.', 'ok');
            setBanner('other-library', null);
          } else {
            b.disabled = false;
            toast('That library could not be loaded. Nothing was changed.', 'error');
            if (r && r.error) console.warn('[ui] importLatestBackup:', r.error);
          }
        },
      });
    }
    actions.push({
      label: 'Not now',
      run: () => {
        libraryOfferDismissed = true;
        setBanner('other-library', null);
      },
    });
    setBanner('other-library', {
      kind: 'info',
      short: 'A newer song library is available',
      text: `A newer song library (saved ${when}) is available from an earlier session.`,
      actions,
    });
  } else setBanner('other-library', null);
}

// REC
if (isWindows(rig)) for (const el of document.querySelectorAll('[title*="⌘"]')) el.title = os(el.title);
const recBtn = $('btn-rec');
const recTime = $('rec-time');
let recTimer = null;
const fmtTime = (s) => {
  const t = Math.max(0, Math.floor(s));
  const hh = Math.floor(t / 3600);
  const mm = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
};
recBtn.addEventListener('click', async () => {
  // called straight from the click so Chrome's save dialog keeps the user gesture
  const r = await controller.record();
  if (r && r.ok === false && !r.cancelled && r.error) {
    console.warn('[ui] recording did not start:', r.error);
    toast('Recording didn’t start. Check that there is free disk space, then try again.', 'error');
  }
});
let surroundRecTold = false;
// SURROUND (D75): the user pressed Headphones or Speakers under Mono output (Settings, a plugin's panel or its window)
controller.addEventListener('mono-off', () => toast('Mono output is off now.', 'info', { ms: 5000 }));
recorder.addEventListener('state', (e) => {
  const det = e.detail || {};
  const st = det.state;
  recBtn.classList.toggle('recording', st === 'recording');
  recBtn.classList.toggle('busy', st === 'starting' || st === 'stopping');
  recBtn.classList.toggle('unavailable', st === 'unavailable');
  recBtn.setAttribute('aria-pressed', String(st === 'recording'));
  // onboarding O11: stopping can take a while (the file is finished and written); say so where the time was
  recTime.classList.toggle('on', st === 'recording' || st === 'stopping');
  recTime.classList.toggle('saving', st === 'stopping');
  if (st === 'stopping') {
    clearInterval(recTimer);
    recTimer = null;
    setText(recTime, 'Saving…');
  }
  if (st === 'recording') {
    // SURROUND (D75): the recorder takes what is heard; say once what that means for Headphones
    if (!surroundRecTold && controller.surroundState().mode === 'headphones') {
      surroundRecTold = true;
      toast('Surround is on Headphones: this recording is for headphones.', 'info', { ms: 6000 });
    }
    clearInterval(recTimer);
    setText(recTime, '00:00');
    recTimer = setInterval(() => setText(recTime, fmtTime(recorder.elapsed)), 250);
    // v11-polish (BACKLOG B, Chrome fallback): Chrome's save-file stream writes a hidden .crswap file and only makes
    // the real file when the recording stops, so closing the tab (or a crash) mid-take loses it: say so where it matters
    if (det.sink === 'fsa') {
      toast(`Recording “${det.filename}”. Chrome writes the file when you stop (until then the folder shows a `
        + '.crswap file), so keep this tab open.', 'info', { ms: 8000 });
    } else toast(`Recording${det.path ? ` to ${shownPath(det.path)}` : det.filename ? ` “${det.filename}”` : ''}`, 'info', { ms: 3000 });
  } else if (st === 'idle' || st === 'unavailable') {
    clearInterval(recTimer);
    recTimer = null;
    setText(recTime, '00:00'); // not "Saving…" for the rest of the service
    const res = det.result;
    if (res && !res.error) {
      const where = res.path ? `Saved ${shownPath(res.path)}` : res.sink === 'fsa' ? `Saved “${res.filename}”` : `Saved “${res.filename}” (downloaded)`;
      toast(`${where} — ${fmtTime(res.durationSec || 0)}`, 'ok', res.path && rig?.revealFile ? { ms: 8000, action: { label: 'Show', run: () => rig.revealFile(res.path) } } : {});
    }
    if (st === 'unavailable') {
      if (det.reason) console.warn('[ui] recording unavailable:', det.reason);
      toast('Recording isn’t available on this computer right now.', 'error');
    }
  }
  document.body.classList.toggle('recording', st === 'recording');
});
recorder.addEventListener('warn', (e) => plainToast(e.detail?.message, 'warn'));

// Ready light (UX state table): "Loading 3/11" → "Ready". Counted from the engine's decoded-sample cache.
const READY_TITLE = 'Every song in the set is loaded and switches instantly';
let readyTimer = null;
function songsLoaded() {
  const ids = store.navIds();
  let done = 0;
  // Lane S: the per-song answer lives in the controller now (the setlist chips show it too); same cache reads
  if (typeof controller.songReady === 'function') {
    for (const id of ids) {
      const r = controller.songReady(id);
      if (r === null) return null;
      if (r) done += 1;
    }
    return { done, total: ids.length };
  }
  try {
    const cache = engine.cache;
    const samplers = engine.registry?.samplers;
    if (!cache?.entries || !samplers) return null;
    for (const id of ids) {
      const song = store.getSong(id);
      if (!song) continue;
      let ok = true;
      for (const sl of song.patch.slots) {
        if (!sl || sl.instrument.type !== 'sampler') continue;
        const def = samplers.get(sl.instrument.id);
        if (!def) continue;
        // v11-polish: has() also answers for a legacy copy its long variant superseded (engine sampler.js)
        const held = (u) => (typeof cache.has === 'function' ? cache.has(u) : cache.entries.has(u));
        for (const L of def.layers || []) for (const smp of L.samples || []) if (!held(smp.url) && !cache.failed?.has?.(smp.url)) ok = false;
      }
      if (ok) done += 1;
    }
  } catch {
    return null;
  }
  return { done, total: ids.length };
}
function renderReady(s) {
  const ready = !!s.ready;
  setLed(readyLed, readyLamp(s).led);
  $('ready-status').classList.toggle('on', ready);
  if (ready || s.instance === 'secondary') {
    $('ready-status').title = READY_TITLE;
    // v11-polish: the theme's voice ("All 19 ready", "Ready to play"); the count only when the voice uses it
    setText(readyText, ready ? say('ready', { total: songsLoaded()?.total || 0 }) : 'Not loaded');
    clearInterval(readyTimer);
    readyTimer = null;
    return;
  }
  const upd = () => {
    const c = songsLoaded();
    setText(readyText, say('loading', c && c.total ? { done: Math.min(c.done, c.total), total: c.total } : {}));
    // onboarding O3: the count is the rest of the set loading behind the current song, which can be played now
    $('ready-status').title = c && c.total
      ? `Loading the songs in the set (${Math.min(c.done, c.total)} of ${c.total} ready). You can play now.`
      : 'Loading sounds. You can play once the song name stops saying “Loading…”.';
  };
  upd();
  if (!readyTimer) readyTimer = setInterval(upd, 500);
}
controller.addEventListener('menu', (e) => {
  if (e.detail?.id === 'openSettings') openSettings();
});

// perform lock + view from the store
let lastView = null;
let lastLock = null;
let lastSongId;
// D24.7 "Esc always panics" (settings.escPanics, per device; absent = off). Off is today's rule: Esc closes what is
// open on Perform first (overlay.js), lets go of a focused control (below), and only then panics (controller). On:
// one Esc on Perform panics at once, whatever is open there (a strip's step panel, a v6 popover, the Quick sheet, the
// range pick, a focused control), and that overlay still closes as today: the press does both. Settings and the Edit
// view keep their Esc (close / cancel, never panic); ⌘. / Ctrl+. are unchanged. A window capture listener that runs
// before overlay.js's and is only there while the setting is on, so with it absent the app is today's (no listener).
let escPanicsOn = false;
let escClosedSettings = null; // the Esc that just closed Settings (its window listener can run before this one)
// skeptic UI6-small F1: typing keeps its Esc, as with every hotkey today (controller.js isTextControl): a text field,
// an IME composition. So does a modal dialog on Perform (the chart view's Add chart: role=dialog aria-modal), like
// Edit's and Settings' dialogs: Esc cancels it and never panics. A range (fader, wheel) is a "focused control": it
// panics. Then today's rule runs (the overlay closes, or the first Esc lets go of the field).
const ESC_TEXT_TYPES = new Set(['text', 'search', 'email', 'number', 'password', 'tel', 'url', '']);
function escTyping(e) {
  if (e.isComposing) return true;
  // the key's target first, as the controller's keyEl (a field that blurred itself on this key was still typed in)
  const t = e.target;
  const el = t instanceof Element && t !== document.body && t !== document.documentElement ? t : document.activeElement;
  if (!el || el === document.body) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && ESC_TEXT_TYPES.has(String(el.type || '').toLowerCase());
}
function escModalOpen() {
  for (const el of document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) {
    if (!el.closest('[hidden]') && el.getClientRects().length > 0) return true;
  }
  return false;
}
function escPanicKey(e) {
  if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (settingsOpen || e === escClosedSettings || store.get().settings.view !== 'perform') return;
  const html = document.documentElement;
  if (html.hasAttribute('data-hotkey-capture') || html.hasAttribute('data-gb-import')) return;
  if (escTyping(e) || escModalOpen()) return;
  // the controller's Esc and the blur-first rule below stand down (one panic per press); overlay.js still closes
  e.preventDefault();
  if (!e.repeat) controller.panic();
}
function applyEscPanics(on) {
  if (on === escPanicsOn) return;
  escPanicsOn = on;
  window[on ? 'addEventListener' : 'removeEventListener']('keydown', escPanicKey, true);
}
// U-CVD (DECISIONS D32): "Colour-blind colours" (settings.cvd 'rg' | 'by', per device; absent = Off) is a class on
// <html>: styles.css swaps every theme's --slot-0..15 for a palette designed for that type and shows each
// instrument's number. The localStorage mirror lets themes/boot.js set the class before first paint. Starts from what
// boot.js did, so with the setting absent and no mirror nothing is touched (Off is today's app).
const CVD_MIRROR = 'worship-rig.cvd';
const htmlCls = document.documentElement.classList;
let cvdShown = htmlCls.contains('cvd-rg') ? 'rg' : htmlCls.contains('cvd-by') ? 'by' : null;
function applyCvd(v) {
  const want = v === 'rg' || v === 'by' ? v : null;
  if (want === cvdShown) return;
  if (cvdShown) htmlCls.remove(`cvd-${cvdShown}`);
  if (want) htmlCls.add(`cvd-${want}`);
  cvdShown = want;
  try {
    if (want) localStorage.setItem(CVD_MIRROR, want);
    else localStorage.removeItem(CVD_MIRROR);
  } catch {
    /* storage blocked: the class still follows the store; the next boot starts Off until the store applies */
  }
}
// C-SHIP (D33): chord charts follow their switch here too (Settings › Perform), armed with the chart section below
let chartArmed = false;
let lastChartOn = store.get().settings.chartView !== false;
function onSettings(state) {
  const st = state.settings;
  applyEscPanics(st.escPanics === true);
  applyCvd(st.cvd);
  if (chartArmed) onChartSettings(state);
  if (st.performLock !== lastLock) {
    lastLock = st.performLock;
    document.body.classList.toggle('perform-locked', !!st.performLock);
    viewSwitch.setDisabled(!!st.performLock, 'edit');
    $('btn-settings').disabled = !!st.performLock;
    if (st.performLock && settingsOpen) closeSettings();
    // U7CFIX Q7: Lock off makes every "Perform lock is on …" warning untrue: take them down now, not in 7 s
    if (!st.performLock) {
      for (const t of [...liveToasts.keys()]) if (t.startsWith(LOCK_TOAST_PREFIX)) dismiss(t);
    }
    // round4-perform P6: the banners' lock-gated actions follow the lock at once, not on the next status tick
    // (a microtask: the first call runs before `lastStatus` is declared below)
    queueMicrotask(() => {
      if (lastStatus) renderStatusBanners(lastStatus);
    });
  }
  if (st.view !== lastView) {
    if (st.view === 'edit' && st.performLock) {
      // ⌘E / menu while locked: stay in Perform
      toast('Perform lock is on — unlock it to edit.', 'warn');
      store.set('settings.view', 'perform');
      return;
    }
    lastView = st.view;
    applyView(st.view);
  }
  const song = state.songs[st.currentSongId];
  if (st.currentSongId !== lastSongId) {
    lastSongId = st.currentSongId;
    master.cancelDrag?.(); // round2-ui #2: 'master.volume' is a current-song alias; don't drag into the next song
    masterPop?.fader.cancelDrag?.();
  }
  master.set(song ? song.patch.fx.master.volume : master.get());
  master.setDisabled(!song);
  if (masterPop) {
    if (song) masterPop.fader.set(song.patch.fx.master.volume);
    else closeMasterPop();
  }
}
store.subscribe(onSettings);
onSettings(store.get());

// status lights
const midiLed = $('midi-led');
const midiName = $('midi-name');
const audioLed = $('audio-led');
const audioText = $('audio-text');
const audioLatency = $('audio-latency');
const readyLed = $('ready-led');
const readyText = $('ready-text');
const setLed = (el, cls) => {
  el.classList.remove('ok', 'warn', 'bad');
  if (cls) el.classList.add(cls);
};
let lastStatus = null;
let midiHintShown = false;
let midiPendingShown = false;
let midiPromptHintShown = false; // round4-perform P7: firstRunHints already told Chrome users about the prompt
// polish-2A ("## l3" UI follow-up): pending is info, never a failure, and a reload would not help
const MIDI_PENDING_TEXT = 'MIDI starting… answer the browser’s permission prompt if it appears.';
const MIDI_PENDING_TEXT_ELECTRON = 'MIDI is taking a while to start. The computer keys A–; play notes meanwhile.';
// v11-polish: the denied sentence and the lamp words follow the theme's voice (shared/voice.js)
const midiDeniedText = () => say('midiDenied');
function renderMidiStatus(s) {
  const m = s.midi || {};
  const listen = midiListen(m);
  setLed(midiLed, midiLamp(m).led);
  if (listen.state === 'listening') {
    // MIDIFB: the all-ports fallback (no keyboard picked; the toast says NO_KEYBOARD_HINT) is amber and names the
    // port(s) it listens to, never green: the iPad's lone "Network Session 1" is not a keyboard
    // skeptic R1-1: a state, not a device name, so it keeps .off (styles.css shows .off words at every width, where a
    // bare name is hidden at <= 1250 px). Narrow windows show just "Listening" (.midi-port hidden at <= 1400 px); the
    // port stays in the tooltip, Settings and the Start here card.
    const words = `Listening: ${listen.label}`;
    if (midiName.textContent !== words) {
      midiName.replaceChildren('Listening', h('span.midi-port', { text: `: ${listen.label}` }));
    }
    midiName.classList.add('off');
  } else if (m.connected) {
    setText(midiName, m.name || 'Connected');
    midiName.classList.remove('off');
  } else if (m.available) {
    setText(midiName, say('midiNoDevice'));
    midiName.classList.add('off');
  } else if (m.pending || m.reason === 'pending') {
    // polish-1 / polish-2A (local L-3 follow-up): Web MIDI has not answered yet (Chrome's permission prompt, a slow
    // CoreMIDI); it attaches by itself when it does, so this is "starting", not an error
    setText(midiName, 'Starting…');
    midiName.classList.add('off');
  } else if (m.reason) {
    setText(midiName, { denied: say('midiBlocked'), unsupported: 'Not supported', failed: 'Error' }[m.reason] || 'Off');
    midiName.classList.add('off');
  } else {
    setText(midiName, 'Waiting…');
  }
  const pending = !!(m.pending || m.reason === 'pending');
  $('midi-status').title = listen.state === 'listening'
    ? `No keyboard picked: listening on ${m.name || listen.label}`
    : m.connected ? `MIDI input: ${m.name}` : pending
    ? nativeShell ? MIDI_PENDING_TEXT_ELECTRON : MIDI_PENDING_TEXT
    : m.reason === 'denied' && !appMidiText ? midiDeniedText()
      : m.reason === 'failed' ? 'MIDI could not start — unplug and replug the keyboard'
        : m.reason ? `MIDI unavailable (${m.reason})` : 'MIDI input';
}
controller.onStatus((s) => {
  const m = s.midi || {};
  const pending = !!(m.pending || m.reason === 'pending');
  renderMidiStatus(s);
  renderAudioStatus(s);
  renderReady(s);
  renderStatusBanners(s);
  if (!midiHintShown && m.available && !m.connected && (m.inputs || []).length === 0 && lastStatus && !lastStatus.midi?.available) {
    midiHintShown = true;
    toast('No MIDI keyboard found. Plug it in any time — it connects automatically. Meanwhile the computer keys A–; play notes.', 'info', { ms: 8000 });
  }
  // pending is not a failure: no "could not start" toast, and midiHintShown stays free for a later denial
  if (pending && !midiPendingShown) {
    midiPendingShown = true;
    if (appMidiText) toast(MIDI_PENDING_TEXT_ELECTRON, 'info', { ms: 10000 });
    else if (!midiPromptHintShown) toast(MIDI_PENDING_TEXT, 'info', { ms: 10000 });
  }
  // round4-perform P7: the "starting" toast goes as soon as MIDI has answered (the lamp says the rest)
  if (!pending) {
    dismiss(MIDI_PENDING_TEXT);
    dismiss(MIDI_PENDING_TEXT_ELECTRON);
  }
  if (!midiHintShown && !pending && m.reason && m.reason !== lastStatus?.midi?.reason) {
    midiHintShown = true;
    if (m.reason === 'denied') toast(appMidiText ? 'MIDI access was denied.' : midiDeniedText(), 'warn', { ms: 10000 });
    else if (m.reason === 'unsupported') toast('This browser has no Web MIDI. Use Chrome or the Worship Rig app to play a MIDI keyboard.', 'warn', { ms: 10000 });
    else toast('MIDI could not start. Unplug and replug the keyboard, then reload.', 'warn');
  }
  lastStatus = s;
});
/**
 * Top-bar sound lamp. onboarding O14: the controller starts out 'running' and only corrects itself on its 1 s tick, so
 * a plain Chrome tab said "Sound OK" under the "Click anywhere to start audio" overlay; the context's own state wins
 * (also re-run when the context changes state or the overlay shows).
 */
function renderAudioStatus(s) {
  if (!s) return;
  const ctxState = engine.ctx?.state;
  const a = s.audio === 'running' && ctxState !== 'running' ? (ctxState ? 'suspended' : 'starting') : s.audio;
  const lat = Number(s.latencyMs) || 0;
  const secondary = s.instance === 'secondary';
  setLed(audioLed, audioLamp(s, ctxState).led);
  const text = { running: 'Sound OK', asleep: 'Asleep', suspended: 'Paused', stalled: 'Stopped', restarting: 'Restarting…' };
  setText(audioText, secondary ? 'Muted' : text[a] || 'Sound');
  setText(audioLatency, lat > 0 ? `${Math.round(lat)} ms` : '— ms');
  audioLatency.classList.toggle('warn', lat >= LATENCY_HIGH);
  audioLatency.title = lat >= LATENCY_HIGH ? 'The delay between key and sound is high (40 ms or more). In Settings, choose “Lowest” delay or another output.' : 'Delay between key and sound';
}
let flashTimer = null;
controller.addEventListener('midi-activity', () => {
  midiLed.classList.add('flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => midiLed.classList.remove('flash'), 90);
});
controller.addEventListener('warn', (e) => {
  const m = e.detail?.message;
  // shown as a persistent banner instead of a toast
  if (m && (m === controller.status.instanceMessage || /another worship rig window/i.test(m) || /newer library from/i.test(m)
    || /^No sound output/.test(m))) return;
  plainToast(m, 'warn');
});
controller.addEventListener('statechange', (e) => {
  if (e.detail?.state === 'restarted' && !noOutput()) toast(e.detail.auto ? 'Sound was restarted automatically.' : 'Sound restarted.', 'ok');
});
// TOUCH3 (D51): the first time a keyboard whose MIDI name names a model of shared/keyboard-models.js connects (and it
// plays no curve of its own), one toast offers that model's starter curve. Shown once per device: `modelOffered` is
// saved with the keyboard once the toast has been up for two seconds (touch3b-skeptic N1, N2: one that flashed by, as
// Settings opened and closed, or that other toasts pushed out, was spent unseen), so ignoring it is an answer too
// (Settings › Your keyboards › Touch…
// keeps the model menu). Nothing under Perform lock or in a second window: the offer waits for the next connection.
// TOUCH3B (D60, touch3-skeptic Q1): nor while the Perform view shows, where "Use its curve" would
// change the touch mid-song. Such a keyboard is left as it was (no `modelOffered`, not in modelOffersShown), so the
// offer comes on its next connection outside Perform (Edit) or when Settings opens: the second because a keyboard
// plugged in on Perform usually stays plugged in, and Settings is where its touch lives. An offer still up when
// Perform shows again (Settings closed onto it, Edit → Perform) is taken down; it was shown, so it stays answered.
function offerKeyboardModels() {
  if (locked() || controller.status?.instance === 'secondary' || performShowing()) return;
  const kbs = store.get().settings.keyboards || {};
  for (const i of midi.inputs || []) {
    if (!i || !i.name || i.state === 'disconnected' || i.virtual || modelOffersShown.has(i.name)) continue;
    const model = starterOffer(i.name, kbs[i.name], i.manufacturer);
    if (!model) continue;
    const spend = () => store.setKeyboard(i.name, { modelOffered: true });
    const t = toast(`This looks like ${aModel(model)}: start from its touch curve?`, 'info', { ms: 20000,
      action: { label: 'Use its curve', run: () => {
        spend();
        useStarterCurve(i.name, model);
      } } });
    if (!t) continue;
    modelOffersShown.add(i.name);
    modelOfferToasts.add(t);
    setTimeout(() => {
      if (t.up()) spend();
      else modelOffersShown.delete(i.name); // it waits again, unless it was answered
    }, MODEL_OFFER_SEEN_MS);
  }
}
/** TOUCH3B: Perform is showing again: take down the offers still up (a gone toast's dismiss does nothing). */
function hideModelOffers() {
  for (const t of modelOfferToasts) t.dismiss();
  modelOfferToasts.clear();
}
function useStarterCurve(name, model) {
  if (locked()) return;
  const w = starterWrite((store.get().settings.keyboards || {})[name], model);
  if (!store.setKeyboard(name, w.apply)) return;
  toast(`${name} starts from the ${model.name} curve. ${MODEL_CAVEAT}`, 'ok', { ms: 12000, action: { label: 'Undo',
    run: () => {
      // only while that curve still plays (a later edit in Settings is not undone from here)
      const now = (store.get().settings.keyboards || {})[name];
      if (sameCurve(now?.velocity, w.apply.velocity)) store.setKeyboard(name, w.undo);
    } } });
}
midi.addEventListener('devices', offerKeyboardModels);

controller.addEventListener('pads-restored', (e) => {
  const n = e.detail?.count;
  if (Number.isFinite(n)) toast(`My Pads reconnected: ${n} key${n === 1 ? '' : 's'}.`, 'ok', { ms: 3000 });
});

// ------------------------------------------------------------------------------------------ Esc safety (UX M1)
// The controller treats Esc as Panic unless the event is defaultPrevented. Panic on Esc only in Perform with no
// dialog / confirm open and nothing focused; otherwise Esc does its usual job (close, cancel, leave a control).
// Registered on document (bubble) *before* controller.start() adds its own document listener, so element handlers
// (ui-edit's confirm cancel etc.) have already run and the controller sees defaultPrevented.
// Only reached in Perform (Edit/Settings return earlier), so Edit's confirms need no selectors here (round2-ui #9).
// body.dataset.dialogOpen (markDialog) is deliberately not read: a confirm left open in the hidden Edit view would
// keep it up and silently disarm Esc = Panic in Perform.
function popupOpen() {
  if (settingsOpen) return true;
  const visible = (el) => el.getClientRects().length > 0;
  for (const el of document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')) {
    if (el.closest('[hidden]') || !visible(el)) continue; // e.g. Settings' inner dialog while the modal is closed
    return true;
  }
  return false;
}
function focusedControl() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  return el.matches?.('button, input, select, textarea, summary, [role="button"], [role="radio"], [role="slider"], [role="spinbutton"], [contenteditable=""], [contenteditable="true"], [tabindex]') ? el : null;
}
// S-review S7: Enter = GO (controller) only on Perform with no dialog open; the controller checks the view and
// body.settings-open itself, this covers the other dialogs (a stray Enter with nothing focused in one never GOes)
// fixenter: e.target too, as the controller reads it: a field that blurred itself on this Enter (its commit) was the
// focused control, so its Enter is not "stray" and keeps its default action (a dialog form's submit).
document.addEventListener('keydown', (e) => {
  if ((e.key !== 'Enter' && e.code !== 'NumpadEnter') || e.defaultPrevented) return;
  const t = e.target;
  const fromControl = t instanceof Element && t !== document.body && t !== document.documentElement;
  if (popupOpen() && !focusedControl() && !fromControl) e.preventDefault();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const view = store.get().settings.view;
  if (view !== 'perform' || popupOpen()) {
    e.preventDefault(); // Edit / dialogs: Esc cancels, never panics (⌘. stays the global panic)
    return;
  }
  const f = focusedControl();
  if (f && !els.overlay.contains(f)) {
    e.preventDefault(); // first Esc just lets go of the focused control; the next one panics
    f.blur?.();
  }
});

// settings modal: backdrop click and Esc close it (Esc does not panic while Settings is open)
els.settings.addEventListener('click', (e) => {
  if (e.target === els.settings) closeSettings();
});
window.addEventListener(
  'keydown',
  (e) => {
    // v11-electron: Esc while recording a global shortcut cancels the recording only (views/settings-mac.js);
    // v11-importer: Esc in the GarageBand import dialog closes that dialog only (views/settings-import.js)
    const html = document.documentElement;
    // UI v6 U6: while the v6 Settings search box holds text, Esc clears it first (views/v6/settings.js)
    // SETTINGS2: on a Settings subpage (Plugins › <plugin>), Esc goes back one level (views/settings-subpage.js)
    const owned = html.hasAttribute('data-hotkey-capture') || html.hasAttribute('data-gb-import')
      || html.hasAttribute('data-settings-search') || html.hasAttribute('data-settings-subpage');
    // skeptic UI6-U7c F3: an Esc while Settings is open is Settings' alone; overlay.js lets the Perform modes that
    // stay open under Settings (v6 MIDI Learn, Arrange: `underModal`) keep it (only an expando, nothing else reads it)
    if (settingsOpen && e.key === 'Escape') e.rigSettingsEsc = true;
    if (settingsOpen && e.key === 'Escape' && !owned) {
      e.preventDefault();
      escClosedSettings = e; // D24.7: this Esc was Settings' (escPanicKey may run after this listener)
      closeSettings();
    }
  },
  true,
);

// buttons blur after a pointer click (Space = sustain only when nothing is focused; SPEC §10)
document.addEventListener('click', (e) => {
  if (e.detail === 0) return;
  const b = e.target instanceof Element ? e.target.closest('button, [role="button"], [role="radio"], input[type="checkbox"], input[type="range"]') : null;
  if (b && !els.settings.contains(b)) queueMicrotask(() => b.blur());
});

// Don't cut the sound (or a take) by closing / reloading the tab (UX M2). Chrome: armed once audio has run.
// Electron asks natively only while recording (its will-prevent-unload dialog is recording-specific), so there the
// guard stays recording-only. n0-skeptic F3: so in the native app, which has no tab to close (the core keeps sounding
// through a reload) and no public WKWebView beforeunload prompt to show the question with.
let audioHasRun = false;
window.addEventListener('beforeunload', (e) => {
  if (engine.ctx && engine.ctx.state === 'running') audioHasRun = true;
  const guard = recorder.isRecording
    || (!isElectron && !nativeShell && audioHasRun && controller.status.instance !== 'secondary');
  if (guard) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ------------------------------------------------------------------------------------------ mount views
// UI v6 (D22; V6ONLY, D64): the v6 Perform (views/v6/perform.js, mounted by mountPerformView below) is the only
// Perform. D64 (2.0.2): the classic Perform, the test-only ?ui6=0 and the __rig.setUiV6 hook are gone; a stored
// settings.uiV6 is ignored but kept (store.js).
let performView = null;
// Quick settings sheet (H-v2): Perform only; the sheet is non-modal, so the keys keep playing while it is open
$('btn-quick').addEventListener('click', () => {
  if (store.get().settings.view !== 'perform') return;
  performView?.toggleQuick();
});

// Chord charts (D7; C-SHIP / native DECISIONS D33: they ship in 2.0; views/v6/chart/ over views/chart/'s logic;
// CONTRACT_CHANGES "C-SHIP (D33)"). settings.chartView absent = on, false = off (Settings › Perform › Chord charts,
// ?chart=1 / ?chart=0, __rig.setChartView(true|false)); it applies at once and is this machine's. On, Perform shows
// the chart's entry at once: the v6 sidebar's Chart module (views/v6/sidebar/modules.js chartPlaceholder). The chart
// itself (its modules, stylesheets, DOM, store listeners) loads only when it is used: that entry tapped (v6 Edit's
// Chart and the Notes module's Chart go through it), a current song with a chart, or a chart this device left up on
// the stage. Off, nothing of it exists.
let chartView = null; // the mounted chart (views/v6/chart/chart.js)
let chartPending = null;
let chartStub = null; // {destroy()}: the entry while the chart is not loaded
const chartOn = () => store.get().settings.chartView !== false;
/** views/chart/core.js CHART_PREFS_KEY (not imported: that loads the chart). */
const CHART_PREFS_KEY = 'worship-rig.chart';
function setChartView(on) {
  store.set('settings.chartView', on ? null : false);
  return on ? loadChart() : applyChartView(); // the DevTools / ?chart=1 switch loads it at once, as before
}
/** Has this device left the chart up on the stage (it comes back at boot as before), or does the song have one? */
function chartWanted() {
  if (store.currentSong()?.chart) return true;
  try {
    const p = JSON.parse(localStorage.getItem(CHART_PREFS_KEY) || 'null') || {};
    return p.stage === true && p.placement !== 'side'; // v6/chart/chart.js: absent = stage
  } catch {
    return false;
  }
}
/** Charts on: the entry (and the chart when it is wanted); off: neither. */
function applyChartView() {
  if (!chartOn()) {
    chartStub?.destroy();
    chartStub = null;
    chartView?.destroy();
    chartView = null;
    return Promise.resolve(false);
  }
  if (chartView) return Promise.resolve(true);
  armChartStub();
  return chartWanted() ? loadChart() : Promise.resolve(false);
}
/** The chart's entry (the v6 sidebar's placeholder module), before the chart is loaded (C-SHIP: nothing else runs). */
function armChartStub() {
  const v6 = performView?.chartMounts?.v6;
  if (chartStub || chartView || !v6) return;
  const side = v6.side;
  side.addModule(v6.placeholder((then) => useChart(then)));
  chartStub = { destroy: () => side.removeModule('chart') };
}
/** The entry was used: load and mount the chart, then `then(view)`. */
function useChart(then) {
  loadChart().then((ok) => {
    if (ok && chartView && typeof then === 'function') then(chartView);
  });
}
/** Load and mount the chart on the v6 Perform (U7b: a sidebar module or the stage); resolves to whether it is mounted. */
function loadChart() {
  if (!chartOn()) return Promise.resolve(false);
  if (chartView) return Promise.resolve(true);
  chartPending ||= loadModule('./views/v6/chart/chart.js', 'mountChartV6').then((mount) => {
    chartPending = null;
    const mounts = performView?.chartMounts; // none until the v6 Perform has mounted
    if (!mount || chartView || !chartOn() || !mounts) return !!chartView;
    armChartStub();
    const stub = chartStub;
    chartStub = null;
    try {
      chartView = mount(ctx, mounts); // the v6 chart takes the placeholder module's place (sidebar addModule)
    } catch (err) {
      console.warn('[ui] mountChartV6 failed', err);
    }
    if (!chartView) {
      stub?.destroy(); // never two entries: a fresh one
      armChartStub();
    }
    return !!chartView;
  });
  return chartPending;
}
/** onSettings (main.js's one settings listener): the switch flipped, or a chart arrived on the current song. */
function onChartSettings(state) {
  const on = state.settings.chartView !== false;
  if (on !== lastChartOn) {
    lastChartOn = on;
    applyChartView();
  } else if (on && chartStub && !chartView && !chartPending && state.songs[state.settings.currentSongId]?.chart) {
    loadChart();
  }
}
{
  // ?chart=1 / ?chart=0 set the switch; the v6 Perform applies it once mounted (mountPerformView → applyChartView)
  const q = new URLSearchParams(location.search).get('chart');
  if (q === '1' || q === '0') {
    store.set('settings.chartView', q === '1' ? null : false);
    lastChartOn = chartOn();
  }
  chartArmed = true;
}

/** Mount the v6 Perform (views/v6/perform.js, once its stylesheet is in), then the chart's entry on it. */
function mountPerformView() {
  return import('./views/v6/perform.js').then(async (mod) => {
    await mod.loadV6Css();
    return mod.mountPerformV6;
  }).catch((err) => {
    console.warn(`[ui] ./views/v6/perform.js not available: ${err && err.message}`);
    return null;
  }).then((mount) => {
    if (performView) return true; // mounted meanwhile (__rig.mountViews)
    // skeptic UI6-small F4: a remount (__rig.mountViews) takes the Revert snapshot over (Edit's changed dots too)
    ctx.carrySnapshot = carriedSnapshot;
    carriedSnapshot = null;
    try {
      performView = mount ? mount(els.perform, ctx) : null;
    } catch (err) {
      console.warn('[ui] Perform mount failed', err);
      performView = null;
    } finally {
      delete ctx.carrySnapshot;
    }
    if (!performView) {
      placeholder(els.perform, 'Perform view failed to load.');
      return false;
    }
    ctx.onBaselineChange(); // R5: the v6 Perform holds the Revert snapshot now (Edit's changed dots)
    applyChartView();
    pluginPanels?.then((p) => p?.attach()); // PANELS: the plugin tabs onto the new sidebar
    return true;
  });
}
let carriedSnapshot = null; // the Revert snapshot between __rig.unmountViews and __rig.mountViews
/** PANELS: plugin-panels.js's API once loaded (the Mac app with a plugin panel only), as a promise; else null. */
let pluginPanels = null;
mountPerformView();

function placeholder(el, text) {
  el.replaceChildren(h('div.view-placeholder', { text }));
}
function settingsPlaceholder(el) {
  const close = h('button.btn', { type: 'button' }, 'Close');
  close.addEventListener('click', () => closeSettings());
  el.replaceChildren(h('div.settings-placeholder', { role: 'dialog', 'aria-label': 'Settings' }, h('h2', { text: 'Settings' }), h('p', { text: 'Settings view loading…' }), close));
}

async function loadModule(path, fnName) {
  try {
    const mod = await import(path);
    return typeof mod[fnName] === 'function' ? mod[fnName] : null;
  } catch (err) {
    console.warn(`[ui] ${path} not available: ${err && err.message}`);
    return null;
  }
}
/**
 * UI v6 U5a / V6ONLY (D64): mount the v6 Edit (views/v6/edit/edit.js mountEditV6, once its stylesheet is in), the
 * only Edit; D64 (2.0.2) removed the classic one (views/edit/shell.js).
 * @returns {Promise<boolean>} whether it is mounted
 */
function mountEditView() {
  return import('./views/v6/edit/edit.js').then(async (mod) => {
    await mod.loadV6EditCss();
    return mod.mountEditV6;
  }).catch((err) => {
    console.warn(`[ui] ./views/v6/edit/edit.js not available: ${err && err.message}`);
    return null;
  }).then((mountEdit) => {
    if (editView) return true; // mounted meanwhile (__rig.mountViews)
    try {
      editView = mountEdit ? mountEdit(els.edit, ctx) || null : null;
    } catch (err) {
      console.warn('[ui] mountEditV6 failed', err);
      editView = null;
    }
    if (!editView) placeholder(els.edit, 'Edit view failed to load.');
    return !!editView;
  });
}
/**
 * D64 test hooks (they replace __rig.setUiV6's off / on; not an API, nothing is stored): take the v6 Perform (with
 * its chart) and Edit down whole, and mount them again; they read this device's layout prefs when they mount.
 * @returns {boolean} true
 */
function unmountViews() {
  chartView?.destroy();
  chartView = null;
  chartStub?.destroy();
  chartStub = null;
  try {
    carriedSnapshot = performView?.savedSnapshot ?? null;
  } catch {
    carriedSnapshot = null;
  }
  for (const v of [performView, editView]) {
    try {
      v?.destroy();
    } catch (err) {
      console.warn('[ui] view destroy failed', err);
    }
  }
  performView = null;
  editView = null;
  ctx.onBaselineChange(); // no Perform holds a snapshot now
  return true;
}
/** @returns {Promise<boolean>} once both are mounted: whether both are */
function mountViews() {
  return Promise.all([mountPerformView(), mountEditView()]).then(([p, e]) => p && e);
}
placeholder(els.edit, 'Edit view loading…');
settingsPlaceholder(els.settings);
els.settings.setAttribute('role', 'dialog');
els.settings.setAttribute('aria-modal', 'true');
els.settings.setAttribute('aria-label', 'Settings');
const viewsReady = Promise.all([
  mountEditView(),
  loadModule('./views/settings.js', 'mountSettings').then((mountSettings) => {
    if (!mountSettings) return;
    try {
      settingsView = mountSettings(els.settings, ctx) || null;
      // round2-ui #11: settings.js renders its own role=dialog aria-modal; the host keeps them only for the placeholder
      if (settingsView) for (const a of ['role', 'aria-modal', 'aria-label']) els.settings.removeAttribute(a);
    } catch (err) {
      console.warn('[ui] mountSettings failed', err);
      settingsPlaceholder(els.settings);
    }
  }),
]);

// ------------------------------------------------------------------------------------------ start
const info = store.loadInfo;
layoutBanners();
if (info.status === 'corrupt') toast('Your saved library could not be read, so the factory songs were loaded. The old data was kept as a backup.', 'error', { ms: 14000 });
else if (info.status === 'future-schema') toast('Your library was saved by a newer version of Worship Rig. It was kept as a backup and the factory songs were loaded.', 'error', { ms: 14000 });

let overlayArmed = false;
function audioRunning() {
  return !!(engine.ctx && engine.ctx.state === 'running');
}
function showOverlay() {
  if (audioRunning() || overlayArmed || opensOutputItself(rig)) return; // no click starts a missing output: the banner says it
  overlayArmed = true;
  renderOverlayText();
  els.overlay.hidden = false;
  renderAudioStatus(lastStatus); // O14: never "Sound OK" under "Click anywhere to start audio"
  const go = async (e) => {
    e?.preventDefault?.();
    await controller.resumeAudio();
    if (audioRunning()) hideOverlay();
  };
  els.overlay.addEventListener('pointerdown', go);
  window.addEventListener('keydown', go, { capture: true, once: true });
  els.overlay._go = go;
}
/** v11-polish: the start overlay's two lines in the theme's voice (index.html carries Classic's as the fallback). */
function renderOverlayText() {
  const t = els.overlay.querySelector('.overlay-title');
  const sub = els.overlay.querySelector('.overlay-sub');
  if (t) setText(t, say('overlayTitle'));
  if (sub) setText(sub, say('overlaySub'));
}
// a theme switch re-words what is showing now (the lamps, the banner, the overlay); toasts keep the words they had
onVoiceChange(() => {
  renderOverlayText();
  if (!lastStatus) return;
  renderMidiStatus(lastStatus);
  if (lastStatus.audio === 'stalled') setText(audioBanner.querySelector('.banner-msg'), stoppedText());
  renderReady(lastStatus);
});
function hideOverlay() {
  els.overlay.hidden = true;
  if (els.overlay._go) {
    els.overlay.removeEventListener('pointerdown', els.overlay._go);
    window.removeEventListener('keydown', els.overlay._go, { capture: true });
  }
  overlayArmed = false;
}
engine.addEventListener('statechange', () => {
  if (audioRunning()) {
    audioHasRun = true;
    hideOverlay();
  }
  renderAudioStatus(lastStatus); // O14
});

async function firstRunHints() {
  if (isElectron || nativeShell || !navigator.permissions?.query) return; // no MIDI permission prompt in the apps
  try {
    const p = await navigator.permissions.query({ name: 'midi' });
    if (p.state !== 'prompt') return;
    midiPromptHintShown = true;
    toast(say('midiPrompt'), 'info', { ms: 10000 });
  } catch {
    /* permission name unsupported */
  }
}

const started = controller.start(); // creates the AudioContext synchronously, then loads the current song
// O-AW-PP: the boot-time patch-pack read says what it added (Settings' Rescan toasts its own result)
started.then(() => controller.packsReady).then((r) => {
  const n = r && Array.isArray(r.added) ? r.added.length : 0;
  if (n) toast(`Patch packs: ${n} song${n === 1 ? '' : 's'} added to your library.`, 'ok');
}).catch(() => {});
firstRunHints();
// Only show the overlay if the context didn't start on its own (autoplay-allowed launchers and Electron start at once).
setTimeout(() => {
  if (!audioRunning()) showOverlay();
}, 600);
started.then(() => {
  if (!audioRunning()) showOverlay();
});
applyView(store.get().settings.view === 'edit' && !locked() ? 'edit' : 'perform');

// SHARE (D110): a setlist file dropped on the window, or opened from Finder / Files / Mail (RigLibrary keeps it until it is
// asked for: at start, then with the menu id), and the sounds that songs from one still want
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (e) => {
    if (e.defaultPrevented || ![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault(); // a file is never loaded in the page's place
    if (type === 'dragover') e.dataTransfer.dropEffect = 'copy';
    else if (e.dataTransfer.files[0]) ctx.share.receiveFile(e.dataTransfer.files[0]);
  });
}
const openedFile = async () => {
  const r = typeof rig?.openedFile === 'function' ? await rig.openedFile() : null;
  if (typeof r?.text === 'string' && !ctx.share.receive(r.text)) toast('That file is not a Worship Rig setlist.', 'error');
};
controller.addEventListener('menu', (e) => {
  if (e.detail?.id === 'openedFile') openedFile();
});
const wantedSounds = () => {
  const wants = Object.values(store.get().songs).some((s) => s.drone?.wanted || s.patch.slots.some((x) => x?.wanted));
  if (!wants || controller.status.instance === 'secondary') return;
  loadSharing().then((s) => {
    const n = s ? s.ctx.share.restore() : 0;
    if (n) toast(`${n === 1 ? 'A song has' : `${n} songs have`} the sounds back that were missing.`, 'ok');
  });
};
started.then(() => {
  openedFile();
  wantedSounds();
  controller.addEventListener('user-samples', wantedSounds);
});

// ------------------------------------------------------------------------------------------ menu-bar mode
// docs/menubar-mode.md (C7 menubar-B). The main bus is created by the controller (menubar-A defaultBus(): the Electron
// relay or BroadcastChannel 'rig-bus'), so this renderer does not open a second one. Here: window visibility →
// controller, low-resource → <html data-low-resource> (styles.css hides the meters, which stops their rAF loops via
// their IntersectionObservers), settings.menuBarMode → Electron main.
const WINDOW_MENU_IDS = { windowShown: true, windowHidden: false, windowFollowDocument: null };
const setWindowVisible = (v) => {
  // idle-cpu R4: a hidden window (Electron keeps rendering: backgroundThrottling is off) hides the meters the way
  // low-resource does, which takes them out of their IntersectionObservers and stops their loops
  document.documentElement.toggleAttribute('data-window-hidden', v === false);
  try {
    controller.setWindowVisible?.(v);
  } catch (err) {
    console.warn('[ui] setWindowVisible failed', err);
  }
};
// Electron keeps backgroundThrottling off (audio), so a hidden window may never fire visibilitychange there; the
// Electron main process reports show/hide as rig menu ids instead (controller re-emits unknown ids as 'menu').
document.addEventListener('visibilitychange', () => setWindowVisible(document.visibilityState !== 'hidden'));
controller.addEventListener('menu', (e) => {
  const id = e.detail?.id;
  if (id in WINDOW_MENU_IDS) setWindowVisible(WINDOW_MENU_IDS[id]);
});
// idle-cpu R4 / menubar-electron: LOCAL's preload re-dispatches main's 'rig:window-visible' IPC on window as a DOM
// event, on every show / hide / minimize in every mode (the menu ids above only come in menu-bar mode)
window.addEventListener('rig:window-visible', (e) => {
  if (typeof e.detail?.visible === 'boolean') setWindowVisible(e.detail.visible);
});
// L-30: a full macOS menu bar gives a new status item no slot, so our tray exists but is invisible. Electron main sends
// the rig menu id 'trayHidden' (once, when tray.getBounds().y >= display height) and 'trayShown' (when it is visible
// again). One info toast per session; Settings › Menu bar shows the same words while the state is hidden
// (settings.js reads <html data-tray-hidden>, set here, and listens for the same ids).
const TRAY_HIDDEN_TEXT = 'The menu-bar icon is hidden — your Mac’s menu bar is full. Hide a few items in System Settings › '
  + 'Control Center, or use the Rig menu › Show Worship Rig.';
let trayToastShown = false;
controller.addEventListener('menu', (e) => {
  const id = e.detail?.id;
  if (id === 'trayHidden') {
    document.documentElement.setAttribute('data-tray-hidden', '');
    if (!trayToastShown) {
      trayToastShown = true;
      toast(TRAY_HIDDEN_TEXT, 'info', { ms: 15000, action: { label: 'Dismiss', run: () => {} } });
    }
  } else if (id === 'trayShown') {
    document.documentElement.removeAttribute('data-tray-hidden');
  }
});
controller.addEventListener('openMain', () => {
  if (isElectron) return; // Electron main shows + focuses the window
  try {
    window.focus();
  } catch {
    /* best effort in a browser tab */
  }
});
// idle-cpu R1 / idle-cpu-ui: the shared meter loop stops once every meter is silent; the controller's activity signal
// (any input incl. note-on, a song applied, drone / master edits, recording, an audio wake) restarts it. 'notes' too,
// for a controller without onActivity.
if (typeof controller.onActivity === 'function') controller.onActivity(() => wakeMeters());
controller.addEventListener('notes', () => wakeMeters());
// L-24: a key press interrupted by a focus loss (window hidden / ⌘H / ⌘-Tab) never activates a button, and key
// auto-repeat never re-activates one (util.js guardKeyActivation)
guardKeyActivation(document, window);
// L-24 diagnostics (the drone flipped synth → off in store and engine while the window was hidden on the Mac, 2 of 4
// runs, with no click on the tile): every change of the current song's drone.mode is logged with the last input kind,
// the window/focus state and the last bus commands, in __rig.diag.drone (≤ 20 entries). Costs one compare per store
// change.
const diag = { drone: [], bus: [] };
controller.addEventListener('bus-command', (e) => {
  diag.bus.push({ t: Math.round(performance.now()), type: e.detail?.type ?? e.detail?.cmd ?? String(e.detail) });
  if (diag.bus.length > 20) diag.bus.shift();
});
let diagDrone = null;
let diagSetStack = null; // the call site of the last store.set(…drone.mode) (the store notifies in a microtask)
const storeSet = store.set;
store.set = function (path, ...rest) {
  if (typeof path === 'string' && path.endsWith('drone.mode')) {
    diagSetStack = new Error().stack.split('\n').slice(2, 9).map((l) => l.trim());
  }
  return storeSet.call(this, path, ...rest);
};
store.subscribe((state) => {
  const song = state.songs[state.settings.currentSongId];
  const mode = song ? `${song.id}:${song.drone.mode}` : null;
  if (mode === diagDrone) return;
  const prev = diagDrone;
  diagDrone = mode;
  if (!prev || !mode || prev.split(':')[0] !== mode.split(':')[0]) return; // a song switch, not a toggle
  let input = null;
  try {
    input = controller._sleepDebug?.().lastInputKind ?? null;
  } catch {
    /* debug only */
  }
  diag.drone.push({ t: Math.round(performance.now()), from: prev.split(':')[1], to: mode.split(':')[1], input,
    focused: document.hasFocus(), visibility: document.visibilityState, active: document.activeElement?.dataset?.testid
      || document.activeElement?.tagName || null, hidden: document.documentElement.hasAttribute('data-window-hidden'),
    bus: diag.bus.slice(-3), setBy: diagSetStack });
  diagSetStack = null;
  if (diag.drone.length > 20) diag.drone.shift();
});
let lastLowRes = null;
controller.onStatus((s) => {
  const low = !!s.lowResource;
  if (low === lastLowRes) return;
  lastLowRes = low;
  document.documentElement.toggleAttribute('data-low-resource', low);
});
let lastMenuBarMode = null;
function mirrorMenuBarMode(state) {
  const on = !!state.settings.menuBarMode;
  if (on === lastMenuBarMode) return;
  lastMenuBarMode = on;
  if (typeof rig?.setMenuBarMode === 'function') {
    Promise.resolve(rig.setMenuBarMode(on)).then((r) => r && r.error && console.warn('[ui] setMenuBarMode:', r.error), () => {});
  }
}
store.subscribe(mirrorMenuBarMode);
mirrorMenuBarMode(store.get());
// v11-electron: settings.hotkeys → globalShortcut, settings.updateCheck → the once-a-day update check (Mac app only)
mirrorShellSettings({ store, rig });
// AUTOUPDATE (2.0.2): one quiet toast when an update can be installed in one click (once per version), or after an
// update restarted the app; the button opens Settings › About, where "Update and restart" is. Never while locked.
if (typeof rig?.onUpdateStatus === 'function' && typeof rig?.installUpdate === 'function') {
  const TOASTED_KEY = 'worship-rig.update.toasted';
  const bootAt = Date.now();
  let toastedLast = false;
  const considerUpdateToast = (s) => {
    let toastedVersion = null;
    try { toastedVersion = localStorage.getItem(TOASTED_KEY); } catch { /* storage off: no memory of it */ }
    const t = updateToastFor(s, { locked: locked(), toastedVersion, toastedLast, sinceLaunchMs: Date.now() - bootAt });
    if (!t) return;
    if (t.kind !== 'update') {
      toastedLast = true;
      toast(t.text, t.kind === 'updated' ? 'ok' : 'warn');
      return;
    }
    try { localStorage.setItem(TOASTED_KEY, t.version); } catch { /* shown again next launch at most */ }
    const run = () => openSettings({ section: 'updates' });
    toast(t.text, 'info', { ms: 12000, action: { label: 'Update…', run } });
  };
  rig.onUpdateStatus(considerUpdateToast);
  Promise.resolve(rig.getUpdateStatus?.()).then(considerUpdateToast, () => {});
}

// Full remote (D49, REMOTE-FULL §4.6 / §4.15, step 8): the Mac side, in the native Mac app only (rig.remote.onRemote,
// native-shell/40-bus.js); Chrome, Electron and the iPad never request remote-mac.js. It loads remote-host.js only
// while Settings › Mac › Remote's "Full remote (beta)" is on. Its Revert snapshot is ctx.macBaseline (R5, above; not
// ctx.baseline, which is the remote page's), read again on each use (remote-mac.js lateBaseline).
let remoteMac = null;
if (nativeShell && typeof rig?.remote?.onRemote === 'function') {
  const changedCount = () => {
    try {
      const p = performView?.changedPaths;
      return Array.isArray(p) ? p.length : null;
    } catch {
      return null;
    }
  };
  Promise.all([import('./remote-mac.js'), Promise.resolve(rig.getInfo?.()).catch(() => null)]).then(([m, i]) => {
    remoteMac = m.startRemoteMac({
      store, controller, engine, rig, toast, setBanner, changedCount, quick,
      performRoot: els.perform, // D52: the "Chart updated" chip goes over whichever Perform is mounted
      openRemoteSettings: () => openSettings({ section: 'remote' }),
      baseline: () => ctx.macBaseline ?? null,
      macVersion: typeof i?.version === 'string' ? i.version : undefined,
    });
  }).catch((err) => console.warn('[remote] the full remote could not start', err));
}

// Plugins (lane PL2, native/apple/Sources/Shared/RigPlugins.swift): a plugin's granted `rig.act` arrives here from
// Swift as __rigShell.pluginAct(from, msg), its `ui.notify` as __rigShell.pluginNotify(name, text), and (lane PL7)
// an integration's rig.get / rig.subscribe as __rigShell.pluginState(from, req), and (PLAYNOTES, 2.2) a plugin's
// play.* as __rigShell.pluginPlay(from, req). Native Mac only; Swift calls them
// only while a plugin runs, so plugin-actions.js (and its remote-host instance) is never requested otherwise. `from`
// is Swift's stamp of the installed plugin, never the plugin's own words. PLUGINS21 (2.1): __rigShell.pluginQuiet()
// answers RigPluginCatalogHost's "is now a quiet moment?" before it installs a staged plugin update.
if (nativeShell && typeof rig?.remote?.onRemote === 'function' && globalThis.__rigShell
  && typeof globalThis.__rigShell === 'object') {
  let pluginActions = null;
  const loadPluginActions = () => {
    pluginActions ||= import('./plugin-actions.js').then((m) => m.createPluginActions({
      store, controller, engine, toast, quick, baseline: () => ctx.macBaseline ?? null,
      // lane PL7: a watched topic's new value, to Swift (RigPluginIntegrations), which fans it out to subscribers
      emit: (topic, value) => {
        Promise.resolve(globalThis.__rigShell?.call?.('pluginStateEvent', { topic, value })).catch(() => {});
      },
      // PLAYNOTES (2.2): an event for a playing plugin (play.stopped / .released / .player), to Swift (RigPluginPlay)
      emitPlay: (id, session, name, data) => {
        Promise.resolve(globalThis.__rigShell?.call?.('pluginPlayEvent', { id, session, name, data }))
          .catch(() => {});
      },
      // ATTACK (2.4): PANIC / Fade out, for every plugin that has played in its run (RigPluginPlay knows them)
      emitPlayAll: (reason, except) => {
        Promise.resolve(globalThis.__rigShell?.call?.('pluginPlayEvent', { all: true, name: 'play.stopped',
          data: { reason }, ...(except ? { except } : {}) })).catch(() => {});
      },
      // AFTERGLOW (2.9): keys.notes / keys.forget for a plugin that listens, to Swift (RigPluginHearing)
      emitKeys: (id, session, name, data) => {
        Promise.resolve(globalThis.__rigShell?.call?.('pluginKeysEvent', { id, session, name, data }))
          .catch(() => {});
      },
      // SOUNDS (2.3): sounds.ended / sounds.stopped for a plugin, to Swift (RigPluginSounds)
      emitSound: (id, session, name, data) => {
        Promise.resolve(globalThis.__rigShell?.call?.('pluginSoundEvent', { id, session, name, data }))
          .catch(() => {});
      },
    }));
    return pluginActions;
  };
  globalThis.__rigShell.pluginAct = (from, msg) => loadPluginActions().then((pa) => pa.act(from, msg), (err) => {
    console.warn('[plugins] plugin-actions.js could not load', err);
    pluginActions = null;
    return { ok: false, error: 'failed' };
  });
  // lane PL7: an integration's rig.get / rig.subscribe (Swift checked the permission and the rates first)
  globalThis.__rigShell.pluginState = (from, req) => loadPluginActions().then((pa) => pa.state(from, req),
    (err) => {
      console.warn('[plugins] plugin-actions.js could not load', err);
      pluginActions = null;
      return { ok: false, error: 'failed' };
    });
  // PLAYNOTES (2.2): a plugin's play.start / .notes / .stop, and Swift's end / config (RigPluginPlay checked the
  // `play` permission, the rates and the events first; plugin-actions.js createPlayHost applies Rig's caps again)
  globalThis.__rigShell.pluginPlay = (from, req) => loadPluginActions().then((pa) => pa.play(from, req),
    (err) => {
      console.warn('[plugins] plugin-actions.js could not load', err);
      pluginActions = null;
      return { ok: false, error: 'failed' };
    });
  // AFTERGLOW (2.9): a plugin's keys.listen, and Swift's end (RigPluginHearing checked the `keys` permission first)
  globalThis.__rigShell.pluginKeys = (from, req) => loadPluginActions().then((pa) => pa.keys(from, req),
    (err) => {
      console.warn('[plugins] plugin-actions.js could not load', err);
      pluginActions = null;
      return { ok: false, error: 'failed' };
    });
  // SOUNDS (2.3): a plugin's sounds.play / .set / .stop, and Swift's end / config (RigPluginSounds checked the permission,
  // the rates and the file, and told the core which file each ref is; plugin-actions.js createSoundHost has the stop rules)
  globalThis.__rigShell.pluginSound = (from, req) => loadPluginActions().then((pa) => pa.sound(from, req),
    (err) => {
      console.warn('[plugins] plugin-actions.js could not load', err);
      pluginActions = null;
      return { ok: false, error: 'failed' };
    });
  // SURROUND (2.5, D75): a plugin's surround.set, right after the user's own input there (Swift checked that), and the mode
  // that plays, to Swift, for every plugin that may play (RigPluginSurround)
  globalThis.__rigShell.pluginSurround = async (from, req) => (controller.setSurround(req?.mode)
    ? { ok: true, value: { mode: controller.surroundState().mode } }
    : { ok: false, error: 'failed', message: 'this Worship Rig has no Surround' });
  let surroundTold = null;
  controller.addEventListener('surround', (e) => {
    const mode = e.detail?.available ? e.detail.mode : null;
    if (mode === surroundTold) return;
    surroundTold = mode;
    if (mode) Promise.resolve(globalThis.__rigShell.call?.('pluginSurroundEvent', { mode })).catch(() => {});
  });
  // PLUGSOUNDS (2.8, D96): My Samples was read again: the plugins that see instruments hear of it (RigPluginPacks)
  if (rig.platform === 'macos' || rig.platform === 'windows') {
    controller.addEventListener('user-samples', () => {
      Promise.resolve(globalThis.__rigShell.call?.('pluginInstrumentsChanged')).catch(() => {});
    });
  }
  // SETLIST (API 1.1): an integration's setlist.set / setlist.undo (Swift checked the permission, rate and shape;
  // `from` is its stamp). plugin-setlist.js is loaded on the first call only.
  let pluginSetlist = null;
  globalThis.__rigShell.pluginSetlist = (from, req) => {
    pluginSetlist ||= import('./plugin-setlist.js').then((m) => m.createPluginSetlist({ store, toast }));
    return pluginSetlist.then((ps) => ps.call(from, req), (err) => {
      console.warn('[plugins] plugin-setlist.js could not load', err);
      pluginSetlist = null;
      return { ok: false, error: 'failed' };
    });
  };
  // SONGMAKE (API 1.4): an integration's songs.* / instruments.find (Swift checked the permission, rate, shape and, for
  // `force`, the user's input just before). plugin-songs.js is loaded on the first call only.
  let pluginSongs = null;
  globalThis.__rigShell.pluginSongs = (from, req) => {
    pluginSongs ||= import('./plugin-songs.js').then((m) => m.createPluginSongs({
      store, toast, instruments: () => engine.listInstruments?.() || [], ready: started,
      packs: () => controller.userSamplePacks?.(),
    }));
    return pluginSongs.then((ps) => ps.call(from, req), (err) => {
      console.warn('[plugins] plugin-songs.js could not load', err);
      pluginSongs = null;
      return { ok: false, error: 'failed' };
    });
  };
  // lane PL8 (midway review M4): the plugin instance's lag governor, read-only, for the self-test (null: none yet)
  globalThis.__rigShell.pluginLag = () => (pluginActions ? pluginActions.then((pa) => pa.lag(), () => null) : null);
  // PLUGINS21: a plugin update installs only at a quiet moment, never mid-song: no input (notes, keys, pedals, the
  // remote) for two minutes, no drone sounding and no recording. Synchronous and cheap (Swift polls it).
  // 2.14: nor while Perform is locked; Settings asks for the reasons (shared/quiet-moment.js)
  globalThis.__rigShell.pluginQuietWhy = () => {
    try {
      const m = controller.menuBarState?.();
      return quietBlocks(m ? { idleMs: controller._sleepDebug?.()?.idleMs, droneOn: !!m.droneOn, recording: !!controller.status?.recording,
        sounds: !!engine.sleepBlockers?.().includes('sounds'), locked: locked() } : null); // SOUNDS (2.3): a plugin's recording plays
    } catch (e) {
      return quietBlocks(null);
    }
  };
  globalThis.__rigShell.pluginQuiet = () => !globalThis.__rigShell.pluginQuietWhy().length;
  globalThis.__rigShell.performLocked = locked; // an update never goes in then, also one the user asked for before
  globalThis.__rigShell.pluginNotify = (name, text) => {
    import('./plugin-actions.js').then((m) => toast(`${m.cleanPluginName(name)}: ${m.cleanPluginText(text, 80)}`))
      .catch(() => {});
  };
  // PLUGAUTO (2.6, D80): a plugin was updated by itself. Said once, and never while Perform is locked for the service (as
  // updateToastFor); its page in Settings has the version and the day.
  // LAST28: with its new controls (`controls`: {plugin, added, gone: [{name, label}]}), and the taught ones it lost.
  globalThis.__rigShell.pluginUpdated = (name, version, controls = null) => {
    if (locked()) return;
    const taught = store.get().settings.midiLearn || {};
    const gone = (controls?.gone || []).filter((x) => taught[`plugin:${controls.plugin}:${x.name}`]).map((x) => x.label);
    const added = Number(controls?.added) || 0;
    import('./shared/plugin-text.js').then((m) => toast(m.updatedText(name, version, { added, gone }), 'info',
      added || gone.length ? { ms: 8000 } : {})).catch(() => {});
  };
  // PANELS (2.2, PANEL.md): plugin tabs in Perform's sidebar (plugin-panels.js, RigPluginPanels.swift). The Mac app
  // only (plugins run there; never the iPad app or the remote). plugin-panels.js is loaded only once a plugin has a
  // panel: these two stand in for its hooks until then, and the first answer to `pluginPanels` says whether one has.
  if (rig.platform === 'macos' || rig.platform === 'windows') {
    const shell = globalThis.__rigShell;
    const loadPanels = () => {
      pluginPanels ||= import('./plugin-panels.js').then((m) => m.installPluginPanels({
        rig, shell, sidebar: () => performView?.sidebar || null,
      })).catch((err) => {
        console.warn('[plugins] plugin-panels.js could not load', err);
        pluginPanels = null;
        return null;
      });
      return pluginPanels;
    };
    shell.pluginPanels = (list) => {
      if (Array.isArray(list) && list.length) loadPanels();
    };
    shell.pluginPanel = () => loadPanels(); // it asks for every panel itself once loaded
    try {
      Promise.resolve(shell.call('pluginPanels')).then((r) => {
        if (r && Array.isArray(r.panels) && r.panels.length) loadPanels();
      }, () => {});
    } catch { /* an older host: no panels */ }
  }
}

// test / debugging handle (not an API)
globalThis.__rig = { store, engine, controller, midi, recorder, ctx, views: { get perform() { return performView; }, get edit() { return editView; }, get settings() { return settingsView; } }, ready: started, viewsReady, ui: { setBanner, plainMessage, toast } };
globalThis.__rig.diag = diag;
// Chart view (D7, hidden): the switch, and the mounted view (null while off)
globalThis.__rig.setChartView = setChartView;
Object.defineProperty(globalThis.__rig.views, 'chart', { get: () => chartView, enumerable: true });
// UI v6 (D22, U1): the mounted v6 Perform (null until it has mounted; the same object as views.perform since D64)
Object.defineProperty(globalThis.__rig.views, 'v6', { get: () => performView, enumerable: true });
// D64: take the views down / put them back (tests: teardown checks, a fresh mount that rereads the layout prefs)
globalThis.__rig.unmountViews = unmountViews;
globalThis.__rig.mountViews = mountViews;
globalThis.__rig.meters = { stats: meterClockStats, wake: wakeMeters }; // idle-cpu-ui test hook
globalThis.__rig.theme = { apply: applyTheme, get current() { return themeApplied; }, get pending() { return themePending; } };
// PANELS: plugin-panels.js's API (a promise; null until a plugin has a panel, and outside the native Mac app)
Object.defineProperty(globalThis.__rig, 'pluginPanels', { get: () => pluginPanels, enumerable: true });
// full remote (step 8): the Mac side (null outside the native Mac app, or until remote-mac.js loaded)
Object.defineProperty(globalThis.__rig, 'remoteMac', { get: () => remoteMac, enumerable: true });
