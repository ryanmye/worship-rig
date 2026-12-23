// The full remote's layouts (D49; native/docs/lanes/REMOTE-FULL.md §4.13, §9 step 7): the module switcher (Ryan: "a
// selection menu to jump around to control different things") over the mounted v6 views. No view is forked (R11):
// a module is a place in the mounted views (the v6 Perform's stage, one of its sidebar modules, the v6 Edit, the Song
// bank browser) or one of the remote's own panels (Notes, Record, Settings, Device), and remote.css shows one region
// at a time on a phone from `data-module` on the root.
// - Phone (< 700 px): a bottom tab bar Play · Setlist · Chart · Edit · More; More lists the rest.
// - Tablet (700–1099 px) and laptop (≥ 1100 px): the v6 layout as on the Mac (iPad CSS on a tablet), plus a slim
//   left rail of every module; a sidebar module opens in the v6 sidebar.
// - Phone Edit (§4.13, tier 2): a friendly subset per panel (`data-depth="friendly"`, rows in remote.css
//   FRIENDLY_ROWS), "More…" for the whole panel; tablet and laptop show the whole Edit.
// - Laptop shortcuts (local, §4.13; views review B2): ⌘. / Ctrl+. PANIC from anywhere; Esc as the Mac's (D24.7);
//   ⌘← / ⌘→ songs (Ctrl on non-Apple keyboards, as the Mac) and [ / ] snapshots on Perform only; ⌘E Perform / Edit;
//   1–9 modules; ⌘L Lock (trusted). None of them (but PANIC) while a field, slider, select or button has the focus.
//   Never note keys (KEY_MAP): the remote plays no sound.
// The chosen module is this device's (localStorage).
import { h } from './shell.js';

/** Where a module lives: a view, a v6 sidebar module (`side`), the Song bank, or a remote panel. */
export const MODULES = Object.freeze([
  { id: 'play', label: 'Play', icon: '▶︎', view: 'perform', tab: true },
  { id: 'setlist', label: 'Setlist', icon: '☰', side: 'setlist', tab: true },
  { id: 'chart', label: 'Chart', icon: '♫', side: 'chart', tab: true },
  { id: 'edit', label: 'Edit', icon: '✎', view: 'edit', tab: true, trusted: true },
  { id: 'drone', label: 'Drone', icon: '◎', side: 'drone' },
  { id: 'click', label: 'Click', icon: '♩', side: 'metronome' },
  { id: 'notes', label: 'Notes', icon: '✐', panel: 'notes' },
  { id: 'bank', label: 'Song bank', icon: '⊞', bank: true, trusted: true },
  { id: 'record', label: 'Record', icon: '●', panel: 'record' },
  { id: 'settings', label: 'Settings', icon: '⚙︎', panel: 'settings' },
  { id: 'device', label: 'Device', icon: 'ⓘ', panel: 'device' },
  // PHONECARD (D92): a plugin that plays; there only while the Mac has one that could (`setPlugin`), under its own title
  { id: 'plugins', label: 'Plugin', icon: '≋', panel: 'plugins', tab: true, plugin: true },
]);
const byId = new Map(MODULES.map((m) => [m.id, m]));

/**
 * Phone Edit's friendly subset (§4.13, tier 2): the categories a phone's Edit leaves for "More…", per panel. What
 * stays: Instrument: the sentence, Change instrument, Sound (smart sliders, Brightness / Warmth), Range (low / high
 * note), Space & Echo sends, and the strip's level on Perform; Drone: Sound (on / off, key, level, Synth / My Pads);
 * Effects: Space, Echo; Master: Volume, Tone EQ; Song: its header (key, tempo, notes). One list, drawn into a
 * stylesheet below; test/phase2/remote-full checks every selector still matches the real panels.
 */
export const FRIENDLY_HIDDEN = Object.freeze([
  '[data-testid="v6e-cat-eq"]', '[data-testid="v6e-cat-touch"]', '[data-testid="v6e-cat-sustain"]',
  '[data-testid="v6e-cat-adv"]', '[data-testid="v6e-drone-cat-pads"]', '[data-testid="v6e-drone-cat-behave"]',
  '[data-testid="v6e-effects-cat-chorus"]', '[data-testid="v6e-effects-cat-sends"]',
  '[data-testid="v6e-master-cat-tape"]', '[data-testid="v6e-master-cat-glue"]',
  // DESIGN-E UI-8: Wheels & pedal moved from Master into Edit › Song; it stays behind More… on a phone
  '[data-testid="v6e-song-wheels"]',
]);
/**
 * Controls of the views that are Mac-only (§3) and hidden on every remote layout: Quick › This Mac (Touch, Sustain
 * pedal: the keys at the Mac), Range's Set lowest / highest by playing (a key at the Mac), the EQ's A / B (it would
 * flip the Mac's EQ to compare by ear: no sound here) and Copy as text (no clipboard over http://, §4.12), the drone's
 * My Pads folder (a Mac folder, padFolder is device-local; also in the Drone sound chooser), and the computer-key letters on the keyboards (the Mac's
 * keys play notes; the remote's never do).
 */
export const MAC_ONLY_HIDDEN = Object.freeze([
  '.qs-sec[aria-label="This Mac"]', '.v6e-arms', '.v6e-armhint', '.eqk-ab', '.eqk-copy',
  '[data-testid="v6-drone-pads"]', '[data-testid="v6e-drone-folder"]', '.pkey-letter',
  // DRONECHOOSE: the Drone sound chooser's My Pads folder button (Rescan / Choose folder…: the Mac's folder)
  '[data-testid="v6-dc-folder"]',
  // switch-on review N1: the wheel column (bend, mod, swell by hand) plays at the Mac only (§3.2 "no")
  '.v6-wheel',
  // PANELS (2.2): a plugin's own sidebar tab, its rail icon and its panel (plugins run on the Mac; plugin-panels.js
  // never runs on the remote: this keeps one out of sight if a layout ever carried one)
  '[data-testid^="v6-sb-tab-plugin:"]', '[data-testid^="v6-rb-plugin:"]', '[data-testid="v6-plp-panel"]',
]);
/** Phone-only: the chart's Stage / Sidebar switch (a phone shows the chart as its own module, never on the stage). */
export const PHONE_HIDDEN = Object.freeze(['[data-testid="v6-chart-place"]']);
/**
 * Views review S2: below full access (Control, and D52's Charts & notes), the trusted-only controls the views leave
 * enabled (they opened dialogs or looked live and were refused only at the end) are hidden: Save / Update snapshot,
 * Arrange, the Room (reverb), the key and transpose (Key popover), Revert, Fade out, the Quick sheet, Click's Tap
 * and tempo, Setlist's + Add. Add a chart is hidden for Control only (D52: the Charts & notes level edits and imports
 * charts).
 */
export const CONTROL_HIDDEN = Object.freeze([
  '[data-testid="v6-snap-save"]', '[data-testid="v6-snap-update"]', '[data-testid="v6-arrange"]',
  '[data-testid="v6-space"]', '[data-testid="v6-key"]', '[data-testid="v6-transpose-down"]',
  '[data-testid="v6-transpose-up"]', '[data-testid="v6-revert"]', '[data-testid="v6-fade"]', '[data-testid="v6-quick"]',
  '[data-testid="v6-click-tap"]', '[data-testid="v6-sl-add"]', '[data-testid="v6-snap-new"]',
  '[data-testid="v6-click-down"]', '[data-testid="v6-click-up"]',
  // UI-27: the song bar's Tap (Click's Tap is hidden for the same reason: a tempo write)
  '[data-testid="v6-bpm-tap"]',
]);
/** Control only: Add a chart (the Charts & notes level keeps it). */
// switch-on review S4: and the chart header's "Add a chart…" / "Edit chart…" (Control can't write a chart, and the
// views' Lock look showed it live-looking and dead, its title saying "Perform lock is on")
// D55: and the chart's History (its Undo / Redo / Restore are chart writes)
// UI-11: and the Notes module's Edit (the Charts & notes level writes songs.<id>.notes, D52)
export const CONTROL_ONLY_HIDDEN = Object.freeze(['[data-testid="v6-chart-add"]', '[data-testid="v6-chart-edit"]',
  '[data-testid="v6-chart-history"]', '[data-testid="v6-notes-edit"]']);
/**
 * Views review S2, D52: below full access, shown but not touchable (they read the Mac's state): every control on a
 * strip (ON, fader, steps, Change, ⋯; the strips row still scrolls), the snapshot chips (going to one is trusted,
 * O1), and the Drone module but its ON tile (D34's drone on / off stays, remote-store controlWrite).
 */
export const CONTROL_INERT = Object.freeze(['.v6-strip *', '.v6-snaps .v6-snap',
  '[data-testid="v6-sl-title"]', // NEXTSONG (D91): the set's name stays, its order is a store write
  '[data-testid="v6-drone"] :is(button, input, select, [role="slider"]):not([data-testid="v6-drone-on"])']);
const BELOW_FULL = '.rf:is([data-tier="control"], [data-tier="charts"])';
/** The stylesheet for the lists (inline <style>: the CSP has style-src 'unsafe-inline'). */
export function hiddenCss() {
  return `.rf[data-layout="phone"][data-depth="friendly"] .v6-edit :is(${FRIENDLY_HIDDEN.join(', ')}) `
    + '{ display: none !important; }\n'
    + `.rf :is(${MAC_ONLY_HIDDEN.join(', ')}) { display: none !important; }\n`
    + `.rf[data-layout="phone"] :is(${PHONE_HIDDEN.join(', ')}) { display: none !important; }\n`
    + `${BELOW_FULL} :is(${CONTROL_HIDDEN.join(', ')}) { display: none !important; }\n`
    + `.rf[data-tier="control"] :is(${CONTROL_ONLY_HIDDEN.join(', ')}) { display: none !important; }\n`
    + `${BELOW_FULL} :is(${CONTROL_INERT.join(', ')}) { pointer-events: none !important; }\n`;
}
export const MODULE_KEY = 'worship-rig.remote.full.module';
/** §4.13 breakpoints. */
export const PHONE_MAX = 699;
export const LAPTOP_MIN = 1100;

/** The layout for a viewport width. */
/** Views review S6: a short side under this is a phone, landscape included (an iPhone is 390–430 px short). */
export const PHONE_SHORT = 500;
/**
 * The layout for a viewport (views review S6: by its shorter side too, not the width alone, so a phone turned
 * landscape, 844 × 390, stays a phone rather than a 390 px tall tablet).
 * @param {number} w
 * @param {number} [h] default w
 * @param {boolean} [coarse] a touch screen (pointer: coarse): ≤ 500 px tall is a phone too
 * @returns {'phone'|'tablet'|'laptop'}
 */
export const layoutFor = (w, h = w, coarse = false) => (w <= PHONE_MAX || Math.min(w, h) < PHONE_SHORT
  || (coarse && h <= PHONE_SHORT) ? 'phone' : w >= LAPTOP_MIN ? 'laptop' : 'tablet');

/** Apple keyboards use ⌘ for the Mac's shortcuts, others Ctrl (views review B2: as the Mac's controller.js). */
export const APPLE = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad|iPod/.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);
/** The shortcut modifier for this device: ⌘ on Apple, Ctrl elsewhere. */
const modOf = (e) => (APPLE ? e.metaKey : e.ctrlKey);

/**
 * Views review B2: does the key belong to the control it is aimed at? A text field, a slider (native range or
 * role=slider), a select, a button (they all take arrows, Space or digits themselves) or editable text: no shortcut
 * then but PANIC.
 * @param {KeyboardEvent} e
 * @returns {boolean}
 */
export function keyForControl(e) {
  const t = e.target;
  if (!t || !t.tagName) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName.toLowerCase();
  if (['input', 'textarea', 'select', 'button'].includes(tag)) return true;
  const role = t.getAttribute ? t.getAttribute('role') : null;
  return ['slider', 'button', 'spinbutton', 'textbox', 'combobox', 'tab', 'menuitem', 'option'].includes(role);
}

/**
 * Views review S1: a modal dialog on screen, by main.js escModalOpen's test (a shown one only: the mounted Edit keeps
 * hidden alertdialogs, which made every Esc look like a dialog's).
 * @param {Document} [doc]
 * @returns {boolean}
 */
export function modalOpen(doc = document) {
  for (const el of doc.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) {
    if (!el.closest('[hidden]') && el.getClientRects().length > 0) return true;
  }
  return false;
}

/**
 * Is a keyboard event aimed at text entry (no shortcut then)?
 * @param {KeyboardEvent} e
 */
function typing(e) {
  const t = e.target;
  if (!t || !t.tagName) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset'].includes((t.type || '').toLowerCase());
}

/**
 * @param {object} o
 * @param {ReturnType<import('./shell.js').mountShell>} o.shell
 * @param {object} o.store
 * @param {object} o.controller
 * @param {() => ('control'|'trusted'|null)} o.tier
 * @param {{show(id:string):void}} o.panels panels.js
 * @param {Window} [o.win]
 * @returns {object} {select(id), get module(), get layout(), attach(views), more(open), destroy()}
 */
export function mountLayout(o) {
  const { shell, store, controller } = o;
  const win = o.win || window;
  const root = shell.el;
  const offs = [];
  let views = null; // views.js, once mounted
  let module = 'play';
  try {
    const m = win.localStorage.getItem(MODULE_KEY);
    if (byId.has(m)) module = m;
  } catch {
    /* storage blocked */
  }
  const coarseMq = typeof win.matchMedia === 'function' ? win.matchMedia('(pointer: coarse)') : null;
  const measure = () => layoutFor(win.innerWidth, win.innerHeight, !!(coarseMq && coarseMq.matches));
  const orientOf = () => (win.innerWidth > win.innerHeight ? 'landscape' : 'portrait');
  let layout = measure();
  let orient = orientOf();
  let depth = 'friendly';
  const onModules = new Set(); // PHONECARD: told after every change of module or layout
  let plug = null; // PHONECARD: {title, play}, or null: no tab
  let plugWanted = module === 'plugins'; // this device was last on it: back to it once the Mac has said there is one

  // ---- the phone tab bar + More sheet; the rail
  const tabBtn = (m) => h('button.rf-tab', { type: 'button', 'data-module': m.id, 'data-testid': `rf-tab-${m.id}`,
    'aria-label': m.label, onclick: () => select(m.id) }, h('span.rf-tab-i', { 'aria-hidden': 'true', text: m.icon }),
  h('span.rf-tab-l', { text: m.label }));
  const moreBtn = h('button.rf-tab', { type: 'button', 'data-module': 'more', 'data-testid': 'rf-tab-more',
    'aria-label': 'More', 'aria-expanded': 'false', onclick: () => more(!sheetOpen) },
  h('span.rf-tab-i', { 'aria-hidden': 'true', text: '⋯' }), h('span.rf-tab-l', { text: 'More' }));
  const tabs = h('nav.rf-tabs', { 'data-testid': 'rf-tabs', 'aria-label': 'Modules' },
    ...MODULES.filter((m) => m.tab).map(tabBtn), moreBtn);
  const sheet = h('div.rf-more', { 'data-testid': 'rf-more', hidden: true, role: 'menu' },
    ...MODULES.filter((m) => !m.tab).map((m) => h('button.rf-more-item', { type: 'button', role: 'menuitem',
      'data-module': m.id, 'data-testid': `rf-more-${m.id}`, onclick: () => select(m.id) },
    h('span.rf-tab-i', { 'aria-hidden': 'true', text: m.icon }), h('span', { text: m.label }))));
  const rail = h('nav.rf-rail', { 'data-testid': 'rf-rail', 'aria-label': 'Modules' },
    ...MODULES.map((m, i) => h('button.rf-rail-b', { type: 'button', 'data-module': m.id,
      'data-testid': `rf-rail-${m.id}`, title: i < 9 ? `${m.label} (${i + 1})` : m.label, 'aria-label': m.label,
      onclick: () => select(m.id) }, h('span.rf-tab-i', { 'aria-hidden': 'true', text: m.icon }),
    h('span.rf-rail-l', { text: m.label }))));
  // phone Edit: the friendly subset first, "More…" for the whole panel (§4.13)
  const depthBtn = h('button.rf-btn.rf-depth', { type: 'button', 'data-testid': 'rf-edit-more',
    onclick: () => setDepth(depth === 'friendly' ? 'full' : 'friendly') });
  // tablet / laptop: a remote panel is a card over the stage; Close goes back to the module before it
  let lastStage = 'play';
  const closeBtn = h('button.rf-btn.rf-panel-close', { type: 'button', 'data-testid': 'rf-panel-close',
    'aria-label': 'Close', text: '✕', onclick: () => select(lastStage) });
  shell.els.panels.prepend(closeBtn);
  const hideStyle = h('style', { 'data-rf-hidden': '' });
  hideStyle.textContent = hiddenCss();
  document.head.append(hideStyle);
  root.append(rail, tabs, sheet);
  // switch-on review N3: its own row at the top of the stage (phone Edit), not floating over the Edit (it covered the
  // EQ curve's high-shelf point)
  shell.els.stage.prepend(depthBtn);
  let sheetOpen = false;

  function more(open) {
    sheetOpen = !!open;
    sheet.hidden = !sheetOpen;
    moreBtn.setAttribute('aria-expanded', String(sheetOpen));
  }
  function setDepth(d) {
    depth = d === 'full' ? 'full' : 'friendly';
    root.dataset.depth = depth;
    depthBtn.textContent = depth === 'friendly' ? 'More…' : 'Fewer';
    depthBtn.setAttribute('aria-pressed', String(depth === 'full'));
    // a category the friendly subset hides was open: the panel's first one instead
    const on = root.querySelector('.v6-edit .v6e-cn.on');
    if (on && on.getClientRects().length === 0) {
      [...root.querySelectorAll('.v6-edit .v6e-cn')].find((b) => b.getClientRects().length > 0)?.click();
    }
  }
  setDepth('friendly');

  const trusted = () => o.tier() === 'trusted';
  /**
   * Go to a module.
   * @param {string} id
   * @returns {boolean} shown
   */
  function select(id) {
    const m = byId.get(id);
    if (!m || (m.plugin && !plug)) return false;
    if (id !== 'play' || views) plugWanted = false;
    more(false);
    if (m.trusted && !trusted()) {
      shell.needAccess(m.id === 'edit' ? 'edit' : 'use the Song bank'); // switch-on review B1: with an Ask button
      return false;
    }
    if (views) {
      // views review S3: leaving the Song bank closes it (it stayed open over Play, and each visit stacked listeners)
      if (!m.bank && module === 'bank') views.closeBank();
      if (m.view === 'edit') {
        if (!views.setView('edit')) return false;
      } else if (m.view || m.side || m.bank) {
        if (store.get().settings.view !== 'perform') views.setView('perform');
      }
      if (m.side) views.perform?.sidebar?.open(m.side, true);
      if (m.bank && !views.openBank({})) return false;
    }
    if (m.panel) o.panels.show(m.panel);
    else lastStage = id;
    module = id;
    try {
      win.localStorage.setItem(MODULE_KEY, id);
    } catch {
      /* storage blocked */
    }
    render();
    return true;
  }

  function render() {
    root.dataset.layout = layout;
    root.dataset.orient = orient;
    root.dataset.module = module;
    const m = byId.get(module);
    root.dataset.place = m.panel ? 'panel' : m.view === 'edit' ? 'edit' : m.side ? 'side' : m.bank ? 'bank' : 'play';
    shell.els.views.hidden = !views;
    for (const b of root.querySelectorAll('[data-module].rf-tab, .rf-rail-b, .rf-more-item')) {
      const cur = b.dataset.module === module || (b.dataset.module === 'more' && !byId.get(module).tab);
      b.classList.toggle('on', cur);
      if (b.dataset.module !== 'more') b.setAttribute('aria-current', cur ? 'page' : 'false');
      const mm = byId.get(b.dataset.module);
      if (mm && mm.plugin) {
        b.hidden = !plug;
        const label = plug ? plug.title : mm.label;
        const l = b.querySelector('.rf-tab-l, .rf-rail-l');
        if (l.textContent !== label) l.textContent = label;
        b.dataset.play = plug ? plug.play : 'stopped';
        const says = { playing: ': playing', paused: ': paused' }[plug && plug.play] || '';
        b.setAttribute('aria-label', label + says);
        b.title = label;
      }
      b.classList.toggle('needs-trust', !!(mm && mm.trusted && !trusted()));
    }
    depthBtn.hidden = !(layout === 'phone' && module === 'edit' && views);
    for (const fn of onModules) fn();
  }

  // ---- resize: the layout follows the width (an iPad rotation, a laptop window)
  const onResize = () => {
    const l = measure();
    const or = orientOf();
    if (l === layout && or === orient) return;
    layout = l;
    orient = or;
    render();
  };
  win.addEventListener('resize', onResize);
  offs.push(() => win.removeEventListener('resize', onResize));
  // the tier badge asks for the Device panel
  const onModule = (e) => select(e.detail && e.detail.id);
  root.addEventListener('rf-module', onModule);
  offs.push(() => root.removeEventListener('rf-module', onModule));
  offs.push(shell.onRender(() => render()));
  // friendly Edit, after the view's own click handler ran: another rig tab can open on a category the subset hides
  // (each panel remembers its own): its first shown one instead; anything else that opened one (Sound's "More tone
  // shaping: Tone EQ ▸") asked for it: the whole panel
  const onClick = (e) => {
    if (layout !== 'phone' || depth !== 'friendly' || module !== 'edit') return;
    if (!e.target.closest?.('.v6-edit')) return;
    const tab = !!e.target.closest('.v6e-rtabs, .v6e-rig');
    setTimeout(() => {
      const on = root.querySelector('.v6-edit .v6e-cn.on');
      if (!on || on.getClientRects().length > 0) return;
      setDepth(tab ? 'friendly' : 'full');
    }, 0);
  };
  root.addEventListener('click', onClick);
  offs.push(() => root.removeEventListener('click', onClick));

  // ---- laptop shortcuts (local; never note keys)
  // D24.7 as main.js escPanicKey: Esc panics on Perform, never while typing or over a modal dialog, never in Edit.
  // "Esc always panics" off (absent, as on the Mac): what is open closes first (overlay.js preventDefault()s that
  // Esc) and a later Esc panics; on (this device's escPanics): the press does both (a capture listener).
  const escMayPanic = (e) => !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e) && !e.isComposing
    && store.get().settings.view === 'perform' && !sheetOpen && !modalOpen();
  const onEscCapture = (e) => {
    if (e.key !== 'Escape' || store.get().settings.escPanics !== true || !escMayPanic(e)) return;
    e.preventDefault();
    if (!e.repeat) controller.panic();
  };
  win.addEventListener('keydown', onEscCapture, true);
  offs.push(() => win.removeEventListener('keydown', onEscCapture, true));
  const onKey = (e) => {
    const mod = modOf(e);
    if ((e.metaKey || e.ctrlKey) && e.key === '.') { // ⌘. / Ctrl+. PANIC, from anywhere (typing too)
      e.preventDefault();
      controller.panic();
      return;
    }
    if (e.key === 'Escape') {
      if (sheetOpen) {
        more(false);
        e.preventDefault();
      } else if (!e.defaultPrevented && escMayPanic(e) && !e.repeat) controller.panic();
      return;
    }
    if (e.defaultPrevented) return;
    // views review B2: nothing but PANIC while a field, slider, select or button has the key
    if (keyForControl(e) || e.altKey) return;
    if (mod && (e.key === 'e' || e.key === 'E')) {
      e.preventDefault();
      select(module === 'edit' ? 'play' : 'edit');
      return;
    }
    if (mod && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      if (trusted()) store.set('settings.performLock', !store.rawLocked());
      return;
    }
    if (e.shiftKey) return;
    const perform = store.get().settings.view === 'perform';
    // views review B2: songs on ⌘← / ⌘→ (Ctrl elsewhere), as the Mac (controller.js), on Perform only; plain arrows
    // belong to whatever has the focus
    if (mod && e.key === 'ArrowRight' && perform) controller.nextSong();
    else if (mod && e.key === 'ArrowLeft' && perform) controller.prevSong();
    else if (mod || e.metaKey || e.ctrlKey) return;
    else if (e.key === ']' && perform) controller.scenes.next();
    else if (e.key === '[' && perform) controller.scenes.prev();
    else if (/^[1-9]$/.test(e.key) && MODULES[Number(e.key) - 1]) select(MODULES[Number(e.key) - 1].id);
    else return;
    e.preventDefault();
  };
  win.addEventListener('keydown', onKey);
  offs.push(() => win.removeEventListener('keydown', onKey));
  render();

  return {
    select,
    more,
    setDepth,
    get module() {
      return module;
    },
    get layout() {
      return layout;
    },
    get depth() {
      return depth;
    },
    /**
     * PHONECARD: the plugin module is there (its title, `playing` | `paused` | `stopped`) or not (null).
     * @param {{title:string, play:string}|null} p
     */
    setPlugin(p) {
      if (JSON.stringify(p) === JSON.stringify(plug)) return;
      const wanted = p && !plug && plugWanted && views;
      plug = p;
      if (wanted) select('plugins');
      else if (!p && module === 'plugins') select('play');
      else render();
    },
    /** Run `fn` when another module shows. @param {Function} fn @returns {Function} off */
    onModule(fn) {
      onModules.add(fn);
      return () => onModules.delete(fn);
    },
    /** The views mounted (views.js): go to the remembered module. */
    attach(v) {
      const back = plugWanted; // (select ends it: the Mac's answer about plugins may still be on its way)
      views = v;
      if (!select(module)) select('play');
      plugWanted = back && module !== 'plugins';
      // the Song bank closed itself (its ✕, Esc, Try it): Play again rather than an empty stage
      const board = v.perform?.el?.querySelector('.v6-board');
      if (board && typeof MutationObserver === 'function') {
        const mo = new MutationObserver(() => {
          if (module === 'bank' && !board.classList.contains('bank-open')) select('play');
        });
        mo.observe(board, { attributes: true, attributeFilter: ['class'] });
        offs.push(() => mo.disconnect());
      }
    },
    /** Perform / Edit switched inside the views (a strip's ⋯ › Edit, Edit's Perform button): follow it. */
    onView(name) {
      if (!views) return;
      if (name === 'edit' && module !== 'edit') {
        module = 'edit';
        render();
      } else if (name === 'perform' && module === 'edit') {
        module = 'play';
        render();
      }
    },
    /**
     * The tier changed: a control device leaves the trusted-only modules. Views review B1: only a real 'control' tier
     * does; null (offline, reconnecting) is unknown and keeps the module.
     */
    onTier() {
      const t = o.tier();
      if (byId.get(module).trusted && (t === 'control' || t === 'charts') && views) select('play');
      else render();
    },
    destroy() {
      for (const off of offs.splice(0)) off();
      rail.remove();
      hideStyle.remove();
      tabs.remove();
      sheet.remove();
      depthBtn.remove();
      closeBtn.remove();
    },
  };
}
