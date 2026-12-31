// Settings › Plugins (lane PL4; PLUGINS-PROPOSAL §5 "Distribution and UI", §4.3 the developer switch, §4.5; D58 /
// D60 / D61). The Mac app only: settings.js imports this module only when window.rig.plugins exists
// (app/js/plugin-host/rig-plugins.js, which Swift injects). PLUGINS21 (2.1, D65): for everyone. PLUGFOLDER (2.1.x,
// D66): "Add a plugin from a folder" for everyone; a plugin added that way says so ("not checked by Worship Rig").
// The developer switch (`list().developer`) only turns on the Web Inspector for plugin pages.
//
// SETTINGS2 (2.2, rigbuild/settings2/PLAN.md): a list, and a page per plugin (a subpage, views/settings-subpage.js).
//   The list      Installed: one compact row per plugin (name, version, Signed / From a folder, its state, one status
//                 line, an on/off switch, › to its page); folders that failed to load, with why and Remove…; Pause
//                 all plugins by the heading. Available (the signed catalogue: Install / Update / Needs Worship Rig
//                 x). Add a plugin from a folder (Choose folder…). The developer-switch line.
//   Its page      Settings › Plugins › <name>: who made it and where it came from (signed, or from a folder: not
//                 checked), Status with Run / Stop and Enable / Disable (the light, connections, last error, what it
//                 needs, an update), its Settings form inline, Pedal and MIDI buttons (exports with Learn / Clear),
//                 Permissions (the sheet's own lines, shared/plugin-sheet.js permissionLines, and "Keep playing
//                 quietly while I play" for a `play` plugin), its tab in Perform's sidebar (a `panel` plugin), the
//                 Log, then Update / Update from folder / Remove…. It follows live changes; a box you changed keeps
//                 what you typed (a panel's settings.set shows in the others). Deep link: openSettings({section:
//                 'plugins/<id>'}) or {section: 'plugins', page: '<id>'} (settings.js → openPage).
//   The sheet     Install / Update / Enable of something not approved: every permission in plain words (an
//                 upgrade: only what is new; one asking for nothing new is enabled again quietly if it was), and
//                 nothing is enabled until "Allow and enable". Remove asks first; what the plugin added to My
//                 Samples / My Pads / patch packs stays (§5 flow 4).
//   Settings      a form drawn from the manifest's settings (api.md §5): secrets are write-only (a password box that
//                 is always empty, "Saved" or "Not set", and Clear); the host keeps them in the Keychain.
//   Safe start    (⌥ at launch, or RigPluginsOff) a line saying plugins were not started automatically.
//   What is done  (2.14) every plugin that is being got or put in place has a bar, in its rows and on its page, whoever
//                 began it (RigPlugins.setWork; also when Settings opens later). An update that waits says for what, and
//                 Update now installs the copy that is here: after a yes if something plays, never while Perform is locked.
//   Pause all     (lane PL7) stops every running integration; none starts and no export fires until Resume.
// The overlay (the sheet and Remove's confirmation) sets data-gb-import on <html> while open: the flag settings.js,
// main.js, the subpages and the v6 Settings read as "a panel over Settings owns Esc", so Esc closes the overlay only.
import { isWindows, os } from '../shared/platform.js';
import { cleanPluginName, cleanPluginText } from '../shared/plugin-text.js';
import { pluginsSummary } from '../shared/plugin-summary.js';
import { permissionLines, addedPermissions, stateOf, statusText, lastErrorOf, fieldInput, parseField, HEARING_WORDS, UNSIGNED_LINE,
  SIGNED_LINE, FOLDER_LINE, FOLDER_SIGNED_LINE, countText, packAsk, packLine, sizeText } from '../shared/plugin-sheet.js';
import { workText, soundsComing, waitText, stopText } from '../shared/plugin-update.js';
import { songsUsing, usageText } from '../shared/sample-usage.js';
import { pluginBar } from './plugin-bar.js';
import { isSoundPack } from '../shared/sound-packs.js';

/** So many of a plugin's own recordings are listed on its page as they are; more are folded away (SOUNDS, D95). */
const SOUNDS_SHOWN = 12;
/** While a plugin downloads by itself, Available is asked for this often (view() is a few ms, no network). */
const INSTALLING_MS = 1000;
/** How often the page of a plugin whose update waits looks again (ms). */
const WAITS_MS = 5000;
const KIND_WORDS = { importer: 'Importer', integration: 'Integration', content: 'Content pack' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** replaceChildren without the absent parts (replaceChildren would print a null as "null"). */
/** REAL22: how long a press may hold a redraw back (ms). */
const PRESS_MAX = 1500;
const fill = (el, ...kids) => el.replaceChildren(...kids.filter(Boolean));
const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

/**
 * SETTINGS2: the sidebar module id of a plugin's own tab (PANELS, shared/plugin-panel.js panelModuleId; not imported:
 * this module loads nothing of the panels' code).
 * @param {string} id plugin id
 * @returns {string}
 */
export const panelModuleOf = (id) => `plugin:${id}`;

/**
 * SETTINGS2 / PANELS seam: "Tab in Perform's sidebar: Shown / Hidden" on a plugin's page, over the v6 sidebar's own
 * layout (views/v6/sidebar/sidebar.js sidebarLayout(): the same prefs its ⋯ customize list writes).
 * @param {{mods:object[], prefs:()=>object, commit:(next:object)=>void}} layout
 * @param {(prefs:object, id:string, on:boolean, ids:string[])=>object|null} withShown  sidebar.js prefsWithShown: the
 *   customize list's rules (hiding the open tab opens the next one; the last shown tab stays)
 * @returns {{has:(mid:string)=>boolean, shown:(mid:string)=>boolean, set:(mid:string, on:boolean)=>void}}
 */
export function sidebarTabOf(layout, withShown) {
  const hiddenOf = () => {
    const p = layout.prefs();
    return Array.isArray(p && p.hidden) ? p.hidden : [];
  };
  return {
    has: (mid) => (layout.mods || []).some((m) => m && m.id === mid),
    shown: (mid) => !hiddenOf().includes(mid),
    set: (mid, on) => {
      const next = withShown(layout.prefs(), mid, on, (layout.mods || []).map((m) => m.id));
      if (next) layout.commit(next);
    },
  };
}

// SETTINGS2: pluginsSummary lives in shared/plugin-summary.js (Settings shows it before this module loads)
export { pluginsSummary };

/**
 * @param {{plugins: object, h: Function, btn: Function, host: HTMLElement, toast?: Function, learn?: object,
 *   subpage?: object, sidebarTab?: object, onSummary?: Function}} d
 *   plugins: window.rig.plugins; host: the Settings dialog (the overlay covers it); learn (lane PL7, from
 *   settings.js): {start(id), cancel(), clear(id), mapping(id), text(m), subscribe(cb), messages}; subpage
 *   (SETTINGS2, settings.js): {open(key, {title, render, from}), close({focus}), active()} for Settings › Plugins;
 *   sidebarTab: sidebarTabOf(…) (PANELS); songs (SONGMAKE, settings.js): the songs a plugin made {load, list(id),
 *   setlistsOf(songId), remove(module, songId), locked(), subscribe(cb)}; onSummary: the summary changed; quietWhy():
 *   what speaks against an update now (shared/quiet-moment.js quietBlocks); locked(): Perform is
 * @returns {{el: HTMLElement, refresh: Function, shown: Function, hidden: Function, close: Function,
 *   openPage: Function, summary: Function, destroy: Function}}
 */
export function mountPlugins(d) {
  const { plugins: api, h, btn, host } = d;
  const toast = typeof d.toast === 'function' ? d.toast : () => {};
  const learn = isObj(d.learn) && typeof d.learn.start === 'function' ? d.learn : null;
  const sidebarTab = isObj(d.sidebarTab) && typeof d.sidebarTab.has === 'function' ? d.sidebarTab : null;
  const madeSongs = isObj(d.songs) && typeof d.songs.list === 'function' ? d.songs : null;
  let data = { plugins: [], problems: {}, safeStart: false, paused: false, developer: false };
  let loaded = false;
  // PLUGINS21: the catalogue (Available), as rig.plugins.catalog last answered
  let cat = { available: [], off: false, error: null, fetching: false, installing: [], work: {} };
  let loadedCatalog = false;
  let catVersions = ''; // what was installed when the catalogue was read last
  let catTimer = 0;
  const hasCatalog = typeof api.catalog === 'function' && typeof api.installAvailable === 'function';
  let learning = null; // the export control id waiting for a note / CC
  let busy = false;
  let destroyed = false;
  let reading = null; // the list being read, and the one read after it (refresh)
  let readNext = null;
  let page = null; // the open plugin page: {id, sub, parts…, form, logSeq}

  const status = h('p.st-hint.st-pl-status', { role: 'status', 'aria-live': 'polite', 'data-testid': 'pl-status' });
  // PLUGSOUNDS (D96), 2.14: what is done for each plugin now (RigPluginWork.view; null: the host doesn't say what), and its
  // bars: `<place>:<id>` → pluginBar. A bar keeps its element through a redraw, so Cancel keeps its press.
  const bars = new Map();
  const boxes = new Map();
  let waitTimer = 0;
  const quietWhy = typeof d.quietWhy === 'function' ? d.quietWhy : () => [];
  const isLocked = typeof d.locked === 'function' ? d.locked : () => false;
  const say = (text) => {
    status.textContent = text;
    if (page) page.status.textContent = text;
    startingId = null;
  };
  let startingId = null; // REAL22: "Starting X…" is on show for this plugin; refresh() takes it down once it isn't
  const sayStarting = (p) => {
    say(`Starting ${nameOf(p)}…`);
    startingId = p.id;
  };
  /**
   * REAL22: turning an integration on starts it, as Rig does at launch (it said On but stayed Stopped until Run). Not
   * one that still needs a setting, is blocked, or while all plugins are paused; an importer runs only when asked.
   */
  async function startIfReady(id) {
    const now = await api.list().catch(() => null);
    const q = now && Array.isArray(now.plugins) ? now.plugins.find((x) => x.id === id) : null;
    if (!q || q.kind !== 'integration' || !q.enabled || q.blocked || now.paused
      || ['running', 'starting', 'restarting'].includes(q.state)
      || (Array.isArray(q.missing) && q.missing.length)) return;
    await act(() => api.start(id), (r) => (r.ok ? sayStarting(q) : say(`Not started: ${errText(r)}.`)));
  }
  // PLUGFOLDER (D66): for everyone, its own section
  const installBtn = btn('Choose folder…', () => install(), { 'data-testid': 'pl-install', class: 'st-pl-primary',
    title: 'Pick a plugin’s folder, or the one that holds it and its sounds, to copy it into Worship Rig' });
  const folderEl = h('div.st-pl-folder', { 'data-testid': 'pl-folder-section' },
    h('h3.st-h3', { text: 'Add a plugin from a folder' }),
    h('p.st-hint', { text: 'Got a plugin as a folder, with a manifest.json inside? Choose it, or the folder that holds it '
      + 'and its sounds, and Worship Rig copies it in. It stays off until you allow it.' }),
    h('p.st-pl-unsigned', { 'data-testid': 'pl-folder-warning', text: 'Plugins from a folder aren’t checked by '
      + 'Worship Rig. Only add plugins you trust.' }),
    h('div.st-inline.st-pl-actions', {}, installBtn));
  // lane PL7: Pause all plugins (PLUGINS-PROPOSAL §4.1, Q3): the integrations stop, and stay stopped until Resume
  const pauseBtn = btn('Pause all plugins', () => pauseAll(), { 'data-testid': 'pl-pause',
    title: 'Stop every running integration; none starts and no pedal fires one until you resume' });
  const pausedLine = h('p.st-pl-safe', { 'data-testid': 'pl-paused', hidden: true,
    text: 'Paused: no integration runs and no pedal or MIDI button reaches one until you resume.' });
  const safe = h('p.st-pl-safe', { 'data-testid': 'pl-safe-start', hidden: true,
    text: isWindows() ? 'Safe start: plugins were not started automatically this time (Shift was held at launch). Run starts one.'
      : 'Safe start: plugins were not started automatically this time (⌥ was held at launch, or RigPluginsOff is '
      + 'set). Run starts one.' });
  const listEl = h('div.st-pl-list', { role: 'list', 'aria-label': 'Installed plugins', 'data-testid': 'pl-list' });
  const intro = h('p.st-hint', { 'data-testid': 'pl-intro' });
  const devLine = h('p.st-hint', { 'data-testid': 'pl-developer', hidden: true,
    text: 'The developer switch is on: plugin pages can be opened in the Web Inspector (Safari › Develop).' });
  // PLUGINS21: Available (the signed catalogue)
  const availStatus = h('p.st-hint', { 'data-testid': 'pl-avail-status', role: 'status', 'aria-live': 'polite' });
  const availList = h('div.st-pl-list', { role: 'list', 'aria-label': 'Available plugins',
    'data-testid': 'pl-available' });
  const checkBtn = btn('Check again', () => loadCatalog(true), { 'data-testid': 'pl-avail-check',
    title: 'Read Worship Rig’s plugin catalogue again' });
  const availEl = hasCatalog ? h('div.st-pl-avail', { 'data-testid': 'pl-avail-section' },
    h('div.st-pl-headrow', {}, h('h3.st-h3', { text: 'Available' }), checkBtn),
    h('p.st-hint', { text: os('Plugins from Worship Rig’s catalogue. Each is signed, and checked again on your Mac '
      + 'before it installs.') }),
    availStatus, availList) : null;
  const el = h('section.st-section.st-plugins', { 'aria-label': 'Plugins', 'data-section': 'plugins',
    'data-testid': 'settings-plugins' },
  h('h2.st-h2', { text: 'Plugins' }),
  intro,
  safe,
  pausedLine,
  status,
  barOf('add', '', 'pl-bar').el, // a folder that is being added: no row yet
  h('div.st-pl-headrow', {}, h('h3.st-h3', { text: 'Installed', 'data-testid': 'pl-installed-h' }),
    typeof api.pauseAll === 'function' ? pauseBtn : null),
  listEl,
  availEl,
  folderEl,
  devLine);
  intro.textContent = 'Each plugin runs in its own sandbox and can do only what you allowed on its permission sheet. '
    + 'Audio never depends on a plugin. Open one to see its settings, permissions and log.';

  // ------------------------------------------------------------------------------------------------ the subpage
  // settings.js passes Settings' subpages; on its own (a host without them) the page takes the section's place
  const subpage = isObj(d.subpage) && typeof d.subpage.open === 'function' ? d.subpage : localSubpage();
  function localSubpage() {
    let wrap = null;
    let cleanup = null;
    const close = () => {
      if (!wrap) return false;
      if (cleanup) cleanup();
      wrap.remove();
      wrap = null;
      cleanup = null;
      el.hidden = false;
      return true;
    };
    return {
      open(key, o) {
        close();
        wrap = h('div.st-sub.on', { 'data-sub': key }, h('h2.st-sub-title', { text: o.title }));
        const body = h('div.st-sub-body');
        wrap.append(body);
        el.after(wrap);
        el.hidden = true;
        cleanup = o.render(body) || null;
        return { body, setTitle: (t) => { wrap.firstChild.textContent = t; } };
      },
      close,
      active: () => (wrap ? wrap.dataset.sub : null),
    };
  }

  // ------------------------------------------------------------------------------------------------ the overlay
  const titleId = 'st-pl-title';
  const oTitle = h('h2.st-del-title', { id: titleId });
  const oBody = h('div.st-pl-obody', { 'data-testid': 'pl-overlay-body' });
  const oFoot = h('div.st-inline.st-pl-ofoot');
  const card = h('div.st-pl-card', { tabindex: '-1' },
    h('header.st-del-head', {}, oTitle, btn('Close', () => closeOverlay(), { 'aria-label': 'Close',
      'data-testid': 'pl-overlay-close' })),
    oBody, oFoot);
  const overlay = h('div.st-pl-overlay', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId,
    'data-testid': 'pl-overlay', hidden: true }, card);
  host.append(overlay);
  let overlayKind = null; // sheet | remove
  let ownsFlag = false;
  let prevFocus = null;

  function openOverlay(kind, title) {
    overlayKind = kind;
    overlay.dataset.kind = kind;
    oTitle.textContent = title;
    if (overlay.hidden) {
      prevFocus = document.activeElement;
      overlay.hidden = false;
      const html = document.documentElement;
      ownsFlag = !html.hasAttribute('data-gb-import');
      if (ownsFlag) html.setAttribute('data-gb-import', '');
    }
  }
  function closeOverlay() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    overlayKind = null;
    oBody.replaceChildren();
    oFoot.replaceChildren();
    if (ownsFlag) document.documentElement.removeAttribute('data-gb-import');
    ownsFlag = false;
    if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') prevFocus.focus();
  }
  const focusFirst = () => {
    const f = card.querySelector('input:not([disabled]),select,textarea,button.st-pl-primary,button:not([disabled])');
    (f || card).focus();
  };
  const onKey = (e) => {
    if (overlay.hidden || e.key !== 'Escape') return;
    e.preventDefault();
    closeOverlay();
  };
  window.addEventListener('keydown', onKey);
  card.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.stopPropagation(); // Settings' own Tab trap would send focus behind the overlay
    const f = [...card.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea')]
      .filter((x) => x.offsetParent !== null);
    // REAL22: every step is ours: WebKit's own Tab skips buttons (macOS "Keyboard navigation" off), and these
    // questions are all buttons
    e.preventDefault();
    if (!f.length) return;
    const at = f.indexOf(document.activeElement);
    f[e.shiftKey ? (at <= 0 ? f.length : at) - 1 : (at + 1) % f.length].focus();
  });

  // ------------------------------------------------------------------------------------------------ data
  const byId = (id) => data.plugins.find((p) => p.id === id) || null;
  const nameOf = (p) => cleanPluginName(p && p.name);
  const errText = (r) => cleanPluginText((r && r.error) || 'no answer', 300);

  /**
   * The list again. It resolves once a list that was asked for after this call is on show, so who waits for it sees what
   * they just changed: Swift's pushes (a download's progress) overlap with it all the time. One is read at a time; however
   * many ask meanwhile share the next.
   * @returns {Promise<void>}
   */
  function refresh() {
    if (!reading) {
      reading = readList().finally(() => { reading = null; });
      return reading;
    }
    const again = () => {
      readNext = null;
      return refresh();
    };
    readNext ||= reading.then(again, again);
    return readNext;
  }
  async function readList() {
    if (destroyed) return;
    let r;
    try {
      r = await api.list();
    } catch (err) {
      r = { error: String((err && err.message) || err) };
    }
    if (destroyed) return;
    if (!r || r.error || !Array.isArray(r.plugins)) {
      say(`Plugins could not be listed: ${errText(r)}.`);
      return;
    }
    const before = data.plugins;
    // PACKS (D100): a sound pack is no plugin to its user: Settings › Sounds & Samples has it
    data = { plugins: r.plugins.filter((p) => !isSoundPack(p)), problems: isObj(r.problems) ? r.problems : {}, safeStart: r.safeStart === true,
      paused: r.paused === true, developer: r.developer === true };
    if (!loaded) catVersions = versions(); // the first list: Available was asked for with it
    loaded = true;
    followPacks(before);
    // up (or ended): the state badge and the light say it from here
    if (startingId && !['starting', 'restarting'].includes(byId(startingId)?.state)) say('');
    if (page && !byId(page.id)) {
      // removed (here, or elsewhere): back to the list
      const gone = page.name;
      subpage.close({ focus: false });
      if (!status.textContent) say(`${gone} is no longer installed.`);
    }
    render();
    if (page) {
      syncForm(page);
      loadSounds(page);
      loadSongs(page);
      loadLog(page);
    }
    if (typeof d.onSummary === 'function') d.onSummary();
    // an update went in by itself, or a plugin came or went: Available says so too
    if (versions() !== catVersions && loadedCatalog) loadCatalog(false);
    // 2.14: what an update waits for changes without a word from Rig (two minutes pass, the drone ends)
    clearTimeout(waitTimer);
    if (watching && page && updateOf(byId(page.id) || {})?.pending) waitTimer = setTimeout(() => watching && refresh(), WAITS_MS);
  }
  const versions = () => data.plugins.map((p) => `${p.id} ${p.version}`).join('\n');
  const unsub = api.onChange(() => {
    if (host.isConnected && (!el.closest('[hidden]') || page)) refresh();
  });
  // PL4 review N9: Swift pushes changes only while this category is on show (settings.js calls shown / hidden)
  let watching = false;
  const watch = (on) => {
    if (watching === on || typeof api.watch !== 'function') return;
    watching = on;
    Promise.resolve(api.watch(on)).catch(() => {});
  };
  watch(true); // mounted when the category is first shown

  /** The bar of `id` in one place (row, avail, page, add), drawn as it stands now. */
  function barOf(place, id, testid) {
    const key = `${place}:${id}`;
    if (!boxes.has(key)) boxes.set(key, pluginBar({ btn, testid, onCancel: () => api.cancelDownload?.(id) }));
    const box = boxes.get(key);
    drawBar(box, id);
    return box;
  }
  function drawBar(box, id) {
    const w = bars.get(id);
    if (w === undefined) return box.draw();
    const p = byId(id);
    return box.draw(w, workText(w, p ? nameOf(p) : cleanPluginName(offerOf(id)?.name || w?.name) || 'the plugin'));
  }
  let drawn = ''; // the plugins that had a bar at the last redraw: the rows change with them (no Install beside a bar)
  function drawBars() {
    for (const [key, box] of boxes) drawBar(box, key.slice(key.indexOf(':') + 1));
    if ([...bars.keys()].join('\n') !== drawn) render();
  }
  const unbar = typeof api.onProgress === 'function' ? api.onProgress((p) => {
    if (!isObj(p) || typeof p.id !== 'string' || destroyed) return;
    if (p.id && !bars.has(p.id) && !byId(p.id) && !offerOf(p.id)) return; // a sound pack's (settings-packs.js)
    if (p.over === true) {
      // one this page began goes on until it is switched on again (install below)
      if (bars.get(p.id)?.mine) bars.set(p.id, { ...bars.get(p.id), step: 'installing' });
      else bars.delete(p.id);
      if (p.auto === true && loadedCatalog) loadCatalog(false); // Available's button says what it is now
    } else bars.set(p.id, workOf(p, bars.get(p.id)));
    drawBars();
  }) : () => {};
  /** What the host says is done, as a bar takes it (`step` is 2.14's: an older host only pushed downloads). */
  function workOf(p, was) {
    return { ...was, step: p.step || 'downloading', got: Number(p.got) || 0, total: Number(p.total) || 0,
      sounds: Number.isFinite(p.sounds) ? p.sounds : was?.sounds || 0, atMost: p.atMost === true };
  }
  /** After each list or catalogue: Rig's own word on every plugin, also for what began while nobody looked. */
  function followWork(id, w) {
    if (isObj(w)) bars.set(id, workOf(w, bars.get(id)));
    else if (w === null && bars.has(id) && !bars.get(id)?.mine) bars.delete(id);
  }
  const packOf = (p) => (p && isObj(p.soundPack) ? p.soundPack : null);
  /** After each list: a job this page didn't see start has its bar, and what became of one is said once. */
  function followPacks(before) {
    for (const p of data.plugins) {
      followWork(p.id, p.work);
      const now = packOf(p);
      const was = packOf(before.find((x) => x.id === p.id));
      if (now && now.state === 'getting' && isObj(p.work)) continue;
      if (now && now.state === 'getting') {
        const b = bars.get(p.id);
        bars.set(p.id, { step: 'downloading', got: b ? Math.max(b.got, Number(now.got) || 0) : Number(now.got) || 0,
          total: Number(now.total) || (b ? b.total : 0), sounds: Number(now.size) || 0 });
      } else if (was && was.state === 'getting') {
        if (!isObj(p.work)) bars.delete(p.id);
        if (!now) continue;
        if (now.state === 'ready') say(`${nameOf(p)}’s sounds are in My Samples.`);
        else if (now.why) say(`${nameOf(p)}’s sounds didn’t come: ${cleanPluginText(now.why, 300)}.`);
        else if (now.state === 'missing') say(`${nameOf(p)} goes on without its sounds.`);
      }
    }
    drawBars();
  }

  async function act(fn, done) {
    if (busy) return null;
    busy = true;
    render();
    let r;
    try {
      r = await fn();
    } catch (err) {
      r = { ok: false, error: String((err && err.message) || err) };
    }
    busy = false;
    if (destroyed) return r;
    if (done) done(r || { ok: false, error: 'no answer' });
    await refresh();
    return r;
  }

  // ------------------------------------------------------------------------------------------------ actions
  async function pauseAll() {
    const on = !data.paused;
    await act(() => api.pauseAll(on), (r) => say(!r.ok ? `Not changed: ${errText(r)}.` : on
      ? 'Plugins paused: the integrations stopped. Run starts one again once you resume.'
      : 'Plugins resumed. Nothing restarted by itself: Run starts an integration.'));
  }
  const needsSheet = (p) => !isObj(p.approved) || Object.keys(addedPermissions(p.approved, p.permissions)).length > 0;
  async function setOn(p, on) {
    if (!on) {
      return act(() => api.setEnabled(p.id, false), (r) => say(r.ok ? `${nameOf(p)} is off.`
        : `Not disabled: ${errText(r)}.`));
    }
    // only what the user approved: anything new goes through the sheet (the host refuses it otherwise)
    if (needsSheet(p)) return openSheet(p);
    return act(() => api.setEnabled(p.id, true), (r) => {
      say(r.ok ? `${nameOf(p)} is enabled.` : `Not enabled: ${errText(r)}.`);
      return r.ok ? startIfReady(p.id) : undefined;
    });
  }
  const runOf = (p) => {
    const missing = missingOf(p);
    return {
      running: ['running', 'starting', 'restarting'].includes(p.state),
      can: !busy && p.enabled && !missing.length && !(data.paused && p.kind === 'integration'),
      why: !p.enabled ? 'Enable it first' : missing.length ? 'Fill in its settings first'
        : data.paused && p.kind === 'integration' ? 'Plugins are paused: resume them first' : null,
    };
  };
  const missingOf = (p) => (Array.isArray(p.missing) ? p.missing.map((x) => cleanPluginText(x, 200))
    .filter(Boolean) : []);
  const blockedOf = (p) => (typeof p.blocked === 'string' && p.blocked ? cleanPluginText(p.blocked, 200) : '');
  const updateOf = (p) => (isObj(p.update) && typeof p.update.version === 'string' ? p.update : null);

  /** A running integration's connection line (RigPlugins.list `net`), or null. */
  function netLine(p) {
    const n = isObj(p.net) && p.state === 'running' ? p.net : null;
    if (!n) return null;
    const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
    const parts = [`${count(n.open)} open`];
    if (count(n.connecting)) parts.push(`${count(n.connecting)} connecting`);
    const addr = cleanPluginText(n.lastAddress, 64);
    if (addr) parts.push(`last reached ${addr}`);
    const err = cleanPluginText(n.lastError, 200);
    return h('div.st-pl-net', { 'data-testid': `pl-net-${p.id}` },
      h('span', { text: `Connections: ${parts.join(' · ')}` }),
      err ? h('span.st-pl-error', { text: ` · last refused: ${err}` }) : null);
  }

  const exportsOf = (p) => (p.kind === 'integration' && isObj(p.permissions) && Array.isArray(p.permissions.exports)
    ? p.permissions.exports.filter((e) => isObj(e) && typeof e.name === 'string' && /^[A-Za-z][A-Za-z0-9.-]{0,63}$/
      .test(e.name)) : []);

  /** An integration's exports with Learn / Clear (MIDI Learn and pedals, permissions.md `exports`). */
  function exportRows(p) {
    const ex = exportsOf(p);
    // pl7-skeptic N5: only for an enabled, approved integration (the host fires nothing else)
    const approved = isObj(p.approved) && !Object.keys(addedPermissions(p.approved, p.permissions)).length;
    if (!learn || !p.enabled || !approved) return null;
    // LAST28: taught, and gone with an update: said here until the user clears it (its pedal or key plays as before)
    const has = new Set(ex.map((e) => `plugin:${p.id}:${e.name}`));
    const lost = (learn.taught?.(p.id) || []).filter((id) => !has.has(id));
    if (!ex.length && !lost.length) return null;
    return h('div.st-pl-exports', { 'data-testid': `pl-exports-${p.id}` },
      ...ex.map((e) => {
        const id = `plugin:${p.id}:${e.name}`;
        const label = cleanPluginText(e.label, 200) || e.name;
        const m = learn.mapping(id);
        const waiting = learning === id;
        return h('div.st-inline.st-pl-export', { 'data-control': id },
          h('span.st-pl-xlabel', { text: label }),
          h('span.st-map', { 'data-testid': `pl-map-${p.id}-${e.name}`,
            text: waiting ? 'Press a pedal, key or pad…' : learn.text(m, id) }),
          btn(waiting ? 'Cancel' : 'Learn', () => learnExport(id, label), { 'data-testid':
            `pl-learn-${p.id}-${e.name}`, 'aria-label': `Learn ${label}`, disabled: busy || (!!learning && !waiting) }),
          btn('Clear', () => learn.clear(id), { 'data-testid': `pl-unlearn-${p.id}-${e.name}`,
            'aria-label': `Clear ${label}`, disabled: !m || waiting }));
      }),
      ...lost.map((id) => {
        const name = cleanPluginText(id.split(':')[2], 64);
        return h('div.st-inline.st-pl-export', { 'data-control': id },
          h('span.st-pl-xlabel', { text: `${name}: this version doesn’t have it` }),
          h('span.st-map', { text: learn.text(learn.mapping(id), id) }),
          btn('Clear', () => learn.clear(id), { 'data-testid': `pl-unlearn-${p.id}-${name}`, 'aria-label': `Clear ${name}` }));
      }));
  }

  /**
   * PLAYNOTES (API 1.1; SOUNDS: also a `sounds` one, whose recordings go on at half their level): an approved `play`
   * integration's "Keep playing quietly while I play" (off: it stops when the
   * player plays, the default; on: it goes on under the player at velocity 40 at most). PANIC and Pause all always
   * stop it. Rig keeps the choice (RigPluginStore.playUnder), not the plugin.
   */
  function playRow(p) {
    const approved = isObj(p.approved) && (p.approved.play === true || p.approved.sounds === true);
    if (p.kind !== 'integration' || !approved || !api.setPlayUnder) return null;
    const id = `st-pl-under-${p.id}`;
    const box = h('input', { type: 'checkbox', id, 'data-testid': `pl-under-${p.id}`, disabled: busy,
      on: { change: () => act(() => api.setPlayUnder(p.id, box.checked), (r) => say(!r.ok
        ? `Not changed: ${errText(r)}.` : box.checked
          ? `${nameOf(p)} keeps playing quietly while you play. Panic still stops it.`
          : `${nameOf(p)} stops when you play.`)) } });
    box.checked = p.playUnder === true;
    return h('div.st-inline.st-pl-play', {},
      box, h('label', { for: id, text: 'Keep playing quietly while I play' }));
  }

  /**
   * PLUGAUTO (2.6, D80): "Update automatically" (on by default for a plugin that follows the catalogue, off for an
   * unsigned one with a folder), what it means here in one line, and the last update.
   */
  function autoRow(p) {
    const last = isObj(p.lastUpdate) && Number.isFinite(p.lastUpdate.at)
      ? h('p.st-hint', { 'data-testid': `pl-updated-${p.id}`, text: `Updated to ${cleanPluginText(p.lastUpdate.version, 32)} `
        + `on ${new Date(p.lastUpdate.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.` })
      : null;
    if (typeof p.autoUpdate !== 'boolean' || !api.setAutoUpdate) {
      return [p.folderChanged === true ? h('p.st-hint', { 'data-testid': `pl-auto-changed-${p.id}`,
        text: 'Its folder has changed since you added it, so new versions come only from there.' }) : null, last];
    }
    const on = p.autoUpdate;
    const id = `st-pl-auto-${p.id}`;
    const folder = p.updatesFrom === 'folder';
    const hint = folder ? 'When on, Worship Rig installs and runs any newer version put into its folder. Nobody checks it.'
      : cat.off && on ? os('Update checks are off (Settings › Mac › Updates), so nothing new is found.')
        : on ? 'New versions are installed by themselves when nothing is playing. One that asks for more waits for you.'
          : 'New versions wait for you to press Update.';
    return [h('div.st-row', {},
      h('div.st-label', {}, h('span', { id, text: 'Update automatically' }),
        h('span.st-hint', { 'data-testid': `pl-auto-hint-${p.id}`, text: hint })),
      h('div.st-control', {}, h('button.toggle', { type: 'button', 'aria-pressed': String(on), 'aria-labelledby': id,
        class: on ? 'on' : null, 'data-testid': `pl-auto-${p.id}`, on: { click: () => !busy
          && act(() => api.setAutoUpdate(p.id, !on), (r) => say(!r.ok ? `Not changed: ${errText(r)}.` : on
            ? `${nameOf(p)} no longer updates by itself.` : `${nameOf(p)} updates by itself.`)) } },
      h('span.toggle-led', { 'aria-hidden': 'true' }), h('span.toggle-text', { text: on ? 'On' : 'Off' })))), last];
  }

  /** pl7-skeptic S3: closing Settings or leaving the category ends a pending export Learn (the next key would
   *  otherwise be taken with nothing on screen). */
  function cancelLearn() {
    if (!learning || !learn) return;
    learning = null;
    learn.cancel();
    if (!destroyed) render();
  }

  async function learnExport(id, label) {
    if (learning === id) {
      learning = null;
      learn.cancel();
      render();
      return;
    }
    learning = id;
    render();
    let r = null;
    try {
      r = await learn.start(id);
    } catch (err) {
      r = { error: String((err && err.message) || err) };
    }
    if (destroyed || learning !== id) return;
    learning = null;
    const msgs = isObj(learn.messages) ? learn.messages : {};
    // pl7-skeptic S2: a learn that took the control from another mapping says so, as the Learn table does
    const nameOf = typeof learn.name === 'function' ? learn.name : (x) => x;
    const took = r && Array.isArray(r.replaced) && r.replaced.length
      ? ` (it was ${r.replaced.map((x) => cleanPluginText(nameOf(x), 100)).join(', ')})` : '';
    if (r && r.error) say(msgs[r.error] || `Not learned: ${cleanPluginText(r.error, 80)}.`);
    else if (r) say(`${label} → ${learn.text(r, id)}${took}`);
    else say('Nothing was received. Press Learn and try again.');
    render();
  }
  // a mapping changed (learned, cleared, or taken by another learn): the rows show it
  const unlearn = learn && typeof learn.subscribe === 'function' ? learn.subscribe(() => {
    if (!destroyed && !learning) render();
  }) : () => {};

  // ------------------------------------------------------------------------------------------------ install
  /** Install (or Update from folder: the same from the folder it came from), then the sheet: everything for a first
   *  install, only the new for an upgrade; an upgrade asking for nothing new is enabled again if it was (§5 flow 3). */
  async function install(reloadId = null, from = null) {
    if (busy) return;
    const before = new Map(data.plugins.map((p) => [p.id, p]));
    // the bar stays until the plugin is on again as it was: between the two it is off, and must not look switched off
    const over = () => {
      for (const id of [from?.id, reloadId]) if (id && bars.get(id)?.mine) bars.delete(id);
      drawBars();
    };
    let verb = from ? (from.update ? 'Updated' : 'Installed') : reloadId ? 'Updated' : 'Added';
    say(from ? '' : reloadId ? `Updating ${nameOf(byId(reloadId))} from its folder…`
      : 'Choose the plugin’s folder. Copying it can take a moment.');
    busy = true;
    render();
    let r;
    try {
      // PLUGINS21: from the catalogue (Available's Install, Installed's Update): Swift downloads and checks it
      // (2.14: `mine` until it answers; the host says each step)
      if (from) bars.set(from.id, { mine: true, wasOn: before.get(from.id)?.enabled === true, step: from.ready ? 'installing' : 'downloading', got: 0, name: from.name,
        // 2.14.1: how much of an update has to come the host finds out first
        ...(from.canBeLess ? { sounds: 0, total: 0 }
          : { sounds: from.sounds || 0, total: (Number(from.size) || 0) + (Number(from.sounds) || 0) }) });
      if (reloadId) bars.set(reloadId, { mine: true, wasOn: before.get(reloadId)?.enabled === true, step: 'checking' });
      drawBars();
      r = from ? await api.installAvailable(from.id) : reloadId ? await api.reload(reloadId) : await api.install();
    } catch (err) {
      r = { ok: false, error: String((err && err.message) || err) };
    }
    busy = false;
    if (destroyed) return;
    if (!r || !r.ok) over();
    if (from) loadCatalog(false);
    if (destroyed) return;
    if (!r || r.cancelled) {
      say('');
      render();
      return;
    }
    if (!r.ok) {
      say(r.error === 'cancelled' ? 'Cancelled: nothing was installed.' : `Not installed: ${errText(r)}.`);
      render();
      return;
    }
    await refresh();
    const p = byId(r.id);
    if (!p) return over();
    const prev = before.get(p.id);
    if (!from && !reloadId && prev) verb = 'Updated'; // a newer copy of a plugin already added from a folder
    const added = addedPermissions(p.approved, p.permissions);
    // PLUGSOUNDS: sounds it brings now that nobody was asked about: the sheet too
    const pack = packOf(p);
    const asks = !!pack && pack.wanted === null && pack.state === 'missing' && !!packAsk(pack);
    if (isObj(p.approved) && !Object.keys(added).length && !asks) {
      // as it was before (on, running) again; what the host refuses is said (PL4 review N8)
      let after = '';
      if (prev && prev.enabled) {
        const e = await api.setEnabled(p.id, true);
        if (!e || !e.ok) {
          after = ` It stays off: ${errText(e)}.`;
        } else if (prev.state === 'running') {
          const st = await api.start(p.id);
          if (!st || !st.ok) after = ` It didn't start again: ${errText(st)}.`;
        }
      } else if (prev) {
        after = ' It stays off, as it was.';
      }
      await refresh();
      over();
      say(`${verb} ${nameOf(p)} ${p.version}. It asks for nothing new.${after}`);
      return;
    }
    over();
    say(`${verb} ${nameOf(p)} ${p.version}. It stays off until you allow it.`);
    openSheet(p, { restart: !!(prev && prev.enabled && prev.state === 'running') });
  }

  /** Installed's Update (2.14: Update now, for one that is here): asked first if something would be interrupted. */
  function update(p, upd) {
    const go = () => {
      if (isLocked()) return say('Perform is locked. Unlock it to update a plugin.');
      const o = { ...offerOf(p.id), ...upd }; // an older host's update has no sizes: the offer has them
      return install(null, { id: p.id, name: p.name, version: upd.version, update: true, size: o.size, sounds: soundsComing(o, p),
        ready: upd.ready === true, canBeLess: upd.canBeLess === true });
    };
    const why = stopText(p, waitsOf(upd), nameOf(p));
    if (!why || isLocked()) return go();
    openOverlay('update', `Update ${nameOf(p)} now?`);
    oBody.replaceChildren(h('p.st-del-summary', { 'data-testid': 'pl-update-ask', text: why }));
    oFoot.replaceChildren(btn('Update now', () => {
      closeOverlay();
      go();
    }, { class: 'st-pl-primary', 'data-testid': 'pl-update-yes' }),
    btn('Not now', () => closeOverlay(), { 'data-testid': 'pl-update-no' }));
    focusFirst();
    return undefined;
  }
  const waitsOf = (upd) => [...(Array.isArray(upd.waits) ? upd.waits : []), ...quietWhy()];

  // ------------------------------------------------------------------------------------------------ the sheet
  // PLUGFOLDER: where a plugin came from, in its words (a host without `fromFolder` keeps the 2.1.0 lines)
  const fromFolder = (p) => p.fromFolder === true;
  const unsignedLine = (p) => (fromFolder(p) ? FOLDER_LINE : UNSIGNED_LINE);
  const signedLine = (p) => (fromFolder(p) ? FOLDER_SIGNED_LINE : SIGNED_LINE);
  /** The permission lines (the sheet's and the page's: one list, shared/plugin-sheet.js). */
  function permissionList(p, perms, full, testid = 'pl-perms') {
    const open = !!document.querySelector(`[data-testid="${testid}"] .st-pl-names[open]`); // through a redraw of the page
    const lines = permissionLines(perms, p.kind, full, p.settings);
    return h('ul.st-pl-perms', { 'data-testid': testid },
      ...lines.map((l) => (l.names
        ? h('li', { 'data-perm': l.key }, h('details.st-pl-names', { open: open && testid !== 'pl-perms' },
          h('summary', {}, h('span', { text: l.text }), h('span.st-pl-show', { 'aria-hidden': 'true' })),
          h('ul', {}, ...l.names.map((n) => h('li', { text: n })))))
        : h('li', { 'data-perm': l.key, text: l.text }))));
  }

  function openSheet(p, { restart = false } = {}) {
    const upgrade = isObj(p.approved);
    const added = addedPermissions(p.approved, p.permissions);
    const n = permissionLines(added, p.kind, p.permissions, p.settings).filter((l) => l.key !== 'none').length;
    // PLUGSOUNDS: what comes along, and how big it is
    const sounds = packAsk(packOf(p));
    const list = n || !upgrade ? permissionList(p, upgrade ? added : p.permissions, p.permissions)
      : h('ul.st-pl-perms', { 'data-testid': 'pl-perms' });
    if (sounds) list.append(h('li', { 'data-perm': 'soundPack', text: sounds.text }));
    const total = n + (sounds && upgrade ? 1 : 0);
    openOverlay('sheet', `Allow ${nameOf(p)}?`);
    oBody.replaceChildren(
      h('p.st-pl-who', { text: `${nameOf(p)} ${p.version} · ${cleanPluginText(p.author, 100)} · `
        + `${KIND_WORDS[p.kind] || p.kind}` }),
      h('p.st-del-summary', { 'data-testid': 'pl-sheet-ask', text: upgrade
        ? `Version ${p.version} asks for ${countText(total, true)}:`
        : 'If you allow it, it can:' }),
      list,
      p.signed ? h('p.st-hint', { 'data-testid': 'pl-sheet-signed', text: signedLine(p) })
        : h('p.st-pl-unsigned', { 'data-testid': 'pl-sheet-unsigned', text: unsignedLine(p) }),
      h('p.st-hint', { text: 'It can’t do anything else: no other files, no other network, nothing of your library '
        + 'or settings. Disable or Remove it at any time.' }));
    const allow = async (withSounds) => {
      const v = p.version;
      closeOverlay();
      // the version and the permissions this sheet worded: the host approves only those (PL4 review N1)
      await act(() => api.approve(p.id, v, p.permissions, withSounds), async (r) => {
        if (!r.ok) return say(`Not enabled: ${errText(r)}.`);
        say(withSounds && sounds.asks ? `${nameOf(p)} is enabled. Its sounds come next.` : `${nameOf(p)} is enabled.`);
        if (restart) await api.start(p.id);
        else await startIfReady(p.id);
      });
    };
    oFoot.replaceChildren(
      btn('Allow and enable', () => allow(sounds ? true : undefined), { class: 'st-pl-primary', 'data-testid': 'pl-sheet-enable' }),
      ...(sounds?.asks ? [btn('Without the sounds', () => allow(false), { 'data-testid': 'pl-sheet-nosounds',
        title: `Allow it, but don’t get its sounds (${sizeText(packOf(p).size)}). You can get them later on its page.` })] : []),
      btn('Not now', () => {
        closeOverlay();
        say(`${nameOf(p)} stays off.`);
      }, { 'data-testid': 'pl-sheet-cancel' }));
    focusFirst();
  }

  // ------------------------------------------------------------------------------------------------ settings form
  /** The inline form on a plugin's page: loads the stored values, and is drawn again when the fields change. */
  async function loadForm(pg) {
    const p = byId(pg.id);
    const fields = p && Array.isArray(p.settings) ? p.settings : [];
    pg.formSig = JSON.stringify(fields);
    pg.form = null; // until the values are in, nothing syncs into the old rows
    if (!fields.length) {
      pg.formBox.replaceChildren();
      pg.formSec.hidden = true;
      return;
    }
    pg.formSec.hidden = false;
    // drawn again (after Save, Undo changes): the old form stays until the stored values are in (no flash)
    if (!pg.formBox.querySelector('form')) pg.formBox.replaceChildren(h('p.st-hint', { text: 'Loading…' }));
    let r;
    try {
      r = await api.settings(pg.id);
    } catch (err) {
      r = { ok: false, error: String(err) };
    }
    if (page !== pg || destroyed) return;
    if (!r || !r.ok || !Array.isArray(r.fields)) {
      pg.formBox.replaceChildren(h('p.st-pl-err', { text: `The settings could not be read: ${errText(r)}.` }));
      return;
    }
    const values = isObj(r.values) ? r.values : {};
    const secretsSet = isObj(r.secrets) ? r.secrets : {};
    const rows = r.fields.map((f) => fieldRow(f, values[f.key], secretsSet[f.key] === true));
    const err = h('p.st-pl-err', { 'data-testid': 'pl-form-error', role: 'alert' });
    const save = btn('Save', () => saveForm(pg), { class: 'st-pl-primary', 'data-testid': 'pl-form-save' });
    const undo = btn('Undo changes', () => loadForm(pg), { 'data-testid': 'pl-form-cancel',
      title: 'Put back what is saved' });
    pg.form = { id: pg.id, rows, err };
    pg.formGen = (pg.formGen || 0) + 1;
    pg.formBox.replaceChildren(h('form.st-pl-form', { 'data-testid': 'pl-form', 'data-gen': pg.formGen,
      on: { submit: (e) => e.preventDefault() } }, ...rows.map((x) => x.el)), err,
    h('div.st-inline.st-pl-buttons', {}, save, undo));
  }
  async function saveForm(pg) {
    const form = pg.form;
    if (!form) return;
    const p = byId(pg.id);
    const out = { values: {}, secrets: {}, unset: [] };
    let bad = false;
    for (const x of form.rows) {
      const v = x.read();
      x.setError(v.error || '');
      if (v.error) bad = true;
      else if (v.secret) out.secrets[x.key] = v.value;
      else if (v.unset) out.unset.push(x.key);
      else if (!v.skip) out.values[x.key] = v.value;
    }
    if (bad) return;
    const s = await api.saveSettings(pg.id, out.values, out.secrets, out.unset);
    if (page !== pg || destroyed) return;
    if (!s || !s.ok) {
      form.err.textContent = `Not saved: ${errText(s)}${s && s.key ? ` (${s.key})` : ''}.`;
      return;
    }
    for (const x of form.rows) x.clearSecret(); // a secret is never put back into a box
    form.err.textContent = '';
    toast(`${nameOf(p)}: settings saved`);
    say(`${nameOf(p)}: settings saved.`);
    // SETFLOWTEST (the D65 gate): an enabled, approved integration that waited only for these settings starts
    // now, as Run would. Before, a first setup (Install, Allow and enable, then the host) left it Stopped until
    // the user found Run or restarted Rig
    if (p && p.enabled && isObj(p.approved) && missingOf(p).length) await startIfReady(p.id);
    await loadForm(pg); // what is stored now, drawn again (each box's "changed" starts over)
    refresh();
  }
  /**
   * PANELS (2.2, PANEL.md settings.set): a plugin's panel can write its own settings, so the panel and this form stay
   * one source of truth: an open form takes the stored values again. A box the user has changed since it was drawn
   * keeps what they typed (Save then writes theirs); secrets are never sent to the page, so they are left alone.
   */
  async function syncForm(pg) {
    const p = byId(pg.id);
    if (!p) return;
    if (JSON.stringify(Array.isArray(p.settings) ? p.settings : []) !== pg.formSig) {
      loadForm(pg); // another version's fields
      return;
    }
    const form = pg.form;
    if (!form) return;
    let r;
    try {
      r = await api.settings(form.id);
    } catch {
      return;
    }
    if (destroyed || page !== pg || pg.form !== form) return;
    if (!r || !r.ok || !isObj(r.values)) return;
    for (const x of form.rows) x.sync(r.values[x.key]);
  }

  /** One field of the form: its control, and read() → {value} | {error} | {skip} | {unset} | {secret, value}. */
  function fieldRow(f, value, isSet) {
    const key = String(f.key);
    const id = `st-pl-f-${key}`;
    const label = cleanPluginText(f.label, 200) + (f.required === true ? ' (required)' : '');
    const errEl = h('span.st-pl-ferr', { 'data-testid': `pl-ferr-${key}` });
    let control;
    let read;
    let put = () => {}; // draw a stored value (the form's first values, and syncForm's)
    let clearSecret = () => {};
    if (f.type === 'bool') {
      control = h('input', { type: 'checkbox', id, 'data-testid': `pl-field-${key}` });
      put = (v) => { control.checked = v === true; };
      read = () => ({ value: control.checked });
    } else if (f.type === 'choice') {
      control = h('select', { id, 'data-testid': `pl-field-${key}` },
        ...(Array.isArray(f.choices) ? f.choices : []).map((c) => h('option', { value: String(c.value),
          text: cleanPluginText(c.label, 200) || String(c.value) })));
      put = (v) => {
        if (v !== undefined) control.value = String(v);
      };
      read = () => ({ value: control.value });
    } else if (f.type === 'secret') {
      // write-only (api.md §5.1, PL1 review N6): the box starts empty every time; the host never sends the value
      // (the box keeps its own name: `control` becomes the row's wrapper below, and a read of the wrapper's
      // `.value` would drop every typed secret)
      const box = h('input', { type: 'password', id, autocomplete: 'new-password', spellcheck: 'false',
        'data-testid': `pl-field-${key}`, placeholder: isSet ? 'Saved (type to replace)' : 'Not set' });
      const clear = isSet ? h('input', { type: 'checkbox', 'data-testid': `pl-clear-${key}` }) : null;
      read = () => {
        if (clear && clear.checked) return { secret: true, value: null };
        if (!box.value) return { skip: true };
        const v = parseField(f, box.value);
        return v.error ? v : { secret: true, value: v.value };
      };
      clearSecret = () => {
        box.value = '';
      };
      control = h('span.st-inline', {}, box, clear ? h('label.st-pl-clear', {}, clear, ' Clear') : null);
    } else if (f.type === 'map') {
      control = h('textarea', { id, rows: 4, spellcheck: 'false', 'data-testid': `pl-field-${key}`,
        placeholder: 'name = value, one a line' });
      put = (v) => { control.value = fieldInput(f, v); };
      read = () => parseField(f, control.value);
    } else if (f.type === 'number' && f.off === true) {
      const box = h('input', { type: 'text', inputmode: 'decimal', id, 'data-testid': `pl-field-${key}` });
      const off = h('input', { type: 'checkbox', 'data-testid': `pl-off-${key}` });
      put = (v) => {
        off.checked = v === null;
        box.value = v === null ? '' : fieldInput(f, v);
      };
      read = () => (off.checked ? { value: null } : parseField(f, box.value));
      control = h('span.st-inline', {}, box, h('label.st-pl-clear', {}, off, ' Off'));
    } else {
      control = h('input', { type: 'text', id, spellcheck: 'false', 'data-testid': `pl-field-${key}`,
        inputmode: f.type === 'number' ? 'decimal' : null });
      put = (v) => { control.value = fieldInput(f, v); };
      read = () => parseField(f, control.value);
    }
    put(value);
    let drawn = JSON.stringify(read());
    /** A stored value from elsewhere: drawn unless the user has changed this box since it was last drawn. */
    const sync = (v) => {
      if (f.type === 'secret' || JSON.stringify(read()) !== drawn) return;
      put(v);
      drawn = JSON.stringify(read());
    };
    const hint = f.type === 'secret' ? os('Kept in the Keychain; never shown again.') : null;
    const el = h('div.st-row.st-pl-field', { 'data-key': key },
      h('div.st-label', {}, h('label', { for: id, text: label }), hint ? h('span.st-hint', { text: hint }) : null),
      h('div.st-control', {}, control, errEl));
    return { key, el, read, sync, clearSecret, setError: (t) => { errEl.textContent = t; } };
  }

  // ------------------------------------------------------------------------------------------------ log
  async function loadLog(pg) {
    const seq = (pg.logSeq = (pg.logSeq || 0) + 1);
    let r;
    try {
      r = await api.logs(pg.id);
    } catch (err) {
      r = { error: String(err) };
    }
    if (page !== pg || seq !== pg.logSeq || destroyed) return;
    const lines = r && Array.isArray(r.lines) ? r.lines : [];
    pg.logBox.replaceChildren(lines.length
      ? h('ol.st-pl-log', { 'data-testid': 'pl-log' }, ...lines.map((l) => h('li', { 'data-level':
        cleanPluginText(l.level, 8) }, h('span.st-pl-time', { text: Number.isFinite(l.at) ? clock(l.at) : '' }),
      h('span.st-pl-lvl', { text: cleanPluginText(l.level, 8) }), h('span', { text: cleanPluginText(l.text, 2048) }))))
      : h('p.st-hint', { 'data-testid': 'pl-log-empty', text: 'Nothing logged since Rig started.' }));
  }

  // ------------------------------------------------------------------------------------------------ remove
  function confirmRemove(p, why = null) {
    const name = p ? nameOf(p) : cleanPluginText(why && why.id, 64);
    const id = p ? p.id : why.id;
    // PLUGSOUNDS: the folder it brought to My Samples: asked once, here; the songs that use it are named
    const pack = packOf(p);
    const soundsRow = h('div.st-pl-remove-sounds', { hidden: true, 'data-testid': 'pl-remove-sounds' });
    const box = h('input', { type: 'checkbox', id: 'st-pl-remove-box', 'data-testid': 'pl-remove-sounds-box' });
    if (pack && !['missing', 'checking'].includes(pack.state) && api.soundIds) {
      Promise.resolve(api.soundIds(id)).then((r) => {
        if (overlayKind !== 'remove' || !r || !r.ok) return;
        const folder = `“${cleanPluginText(r.name || pack.name, 64)}”`;
        soundsRow.hidden = false;
        if (r.known !== true) {
          soundsRow.replaceChildren(h('p.st-hint', { text: `The folder ${folder} in My Samples stays: it isn’t as it came.` }));
          return;
        }
        const refs = (Array.isArray(r.ids) ? r.ids : []).map((x) => `user:${x}`);
        const songs = d.library ? [...new Map([...songsUsing(d.library(), refs).values()].flat().map((s) => [s.id, s])).values()] : [];
        soundsRow.replaceChildren(h('div.st-inline', {}, box, h('label', { for: box.id,
          text: `Also move its sounds, ${folder} (${sizeText(pack.bytes)}), to ${os('the Trash')}` })),
        h('p.st-hint', { 'data-testid': 'pl-remove-songs', text: songs.length
          ? `${usageText(songs)} Without the sounds those places are silent.` : usageText(songs) }));
      }, () => {});
    }
    openOverlay('remove', `Remove ${name}?`);
    oBody.replaceChildren(
      h('p.st-del-summary', { text: `Its files, its stored data and its settings (secrets too) are deleted${
        p && isObj(p.permissions) && p.permissions.sounds === true ? ', and the copies of your sounds it keeps' : ''}.` }),
      soundsRow,
      h('p.st-hint', { 'data-testid': 'pl-remove-keeps', text: pack
        ? 'The songs it made and anything else it added stay: that is yours.'
        : 'Anything it added to My Samples, My Pads or your patch packs stays, and so do the songs it made: that is yours. '
          + 'Delete sounds separately in Sounds & Samples if you want them gone.' }));
    oFoot.replaceChildren(
      btn('Remove', async () => {
        closeOverlay();
        if (page && page.id === id) subpage.close({ focus: false });
        const also = box.checked;
        await act(() => api.remove(id, also), (r) => say(!r.ok ? `Not removed: ${errText(r)}.` : !also ? `Removed ${name}.`
          : r.soundsStayed ? `Removed ${name}. Its sounds stayed: ${cleanPluginText(r.soundsStayed, 200)}.`
            : `Removed ${name}. Its sounds are in ${os('the Trash')}.`));
        listEl.querySelector('button')?.focus?.();
      }, { class: 'danger st-pl-primary', 'data-testid': 'pl-remove-confirm' }),
      btn('Cancel', () => closeOverlay(), { 'data-testid': 'pl-remove-cancel' }));
    focusFirst();
  }

  /** PLUGSOUNDS: a folder in My Samples that isn't as Rig knows it goes only on the user's word. */
  function confirmReplace(p) {
    const name = `“${cleanPluginText(packOf(p)?.name, 64)}”`;
    openOverlay('replace', `Replace ${name}?`);
    oBody.replaceChildren(h('p.st-del-summary', { text: `Your folder ${name} goes to ${os('the Trash')}, and ${nameOf(p)}’s own takes its `
      + 'place. Anything you put into it goes too.' }));
    oFoot.replaceChildren(btn('Replace', () => {
      closeOverlay();
      act(() => api.replaceSounds(p.id), (r) => r.ok || say(`Not replaced: ${errText(r)}.`));
    }, { class: 'danger st-pl-primary', 'data-testid': 'pl-replace-confirm' }),
    btn('Cancel', () => closeOverlay(), { 'data-testid': 'pl-replace-cancel' }));
    focusFirst();
  }

  // ------------------------------------------------------------------------------------------------ the list
  /** The one line a row shows under its name: what matters most now. */
  function lineOf(p) {
    const blocked = blockedOf(p);
    if (blocked) return { text: `Can’t run: ${blocked}.`, tone: 'bad' };
    const missing = missingOf(p);
    if (p.enabled && missing.length) return { text: `Needs settings: ${missing.join(', ')}.`, tone: 'bad' };
    const err = lastErrorOf(p);
    if (err) return { text: `Last error: ${err}`, tone: 'bad' };
    if (isObj(p.status) && p.state === 'running') {
      const lt = cleanPluginText(p.status.state, 16);
      return { text: statusText(p), tone: ['error', 'bad-config', 'warning'].includes(lt)
        ? 'bad' : 'muted', light: lt };
    }
    const pack = packOf(p);
    const upd = updateOf(p);
    if (upd) return { text: `Version ${cleanPluginText(upd.version, 32)} is ${upd.pending ? 'ready to be installed' : 'available'}.`, tone: 'muted' };
    if (data.paused && p.kind === 'integration') return { text: 'Paused.', tone: 'muted' };
    if (!isObj(p.approved)) return { text: 'Not allowed yet: turn it on to see what it asks for.', tone: 'muted' };
    return { text: cleanPluginText(p.description, 160) || KIND_WORDS[p.kind] || '', tone: 'muted' };
  }
  /** The app's switch look (components/buttons.js toggle: .toggle, aria-pressed), drawn per render. */
  function switchBtn(on, label, onClick, attrs = {}) {
    // never disabled while busy (act() ignores a click then): a disabled button would drop the focus mid-redraw
    return h('button.toggle.st-pl-switch', { type: 'button', 'aria-pressed': String(on), 'aria-label': label,
      class: on ? 'on' : null, on: { click: () => !busy && onClick() }, ...attrs },
    h('span.toggle-led', { 'aria-hidden': 'true' }), h('span.toggle-text', { text: on ? 'On' : 'Off' }));
  }
  const badge = (p) => (p.signed ? h('span.st-pl-badge.st-pl-signed', { text: 'Signed', title: signedLine(p),
    'data-testid': `pl-signed-${p.id}` })
    : h('span.st-pl-badge', { text: fromFolder(p) ? 'From a folder' : 'Unsigned', title: unsignedLine(p),
      'data-testid': `pl-unsigned-${p.id}` }));

  /** AFTERGLOW (2.9): it hears what the player plays, now (RigPlugins.list `hearing`). */
  const hearing = (p) => p.hearing === true && p.state === 'running';
  const hears = (p, key) => (hearing(p) ? h('span.st-pl-hears', {
    'data-testid': `pl-${key}-${p.id}`, text: HEARING_WORDS }) : null);

  /** Its state; while an update of one that was on goes in, that. */
  const goingIn = (p) => bars.get(p.id)?.mine === true && bars.get(p.id).wasOn && bars.get(p.id).step === 'installing';
  const stateNow = (p) => (goingIn(p) ? { state: 'updating', text: 'Updating…', tone: 'busy' } : stateOf(p));
  function row(p) {
    const st = stateNow(p);
    const isOn = !!p.enabled || goingIn(p);
    const line = lineOf(p);
    const blocked = blockedOf(p);
    const sw = blocked && !p.enabled ? null : switchBtn(isOn, `${nameOf(p)}: ${isOn ? 'on' : 'off'}`,
      () => setOn(p, !p.enabled), { 'data-testid': `pl-switch-${p.id}`,
        title: p.enabled ? 'Turn it off (it keeps your approval)' : needsSheet(p)
          ? 'Turn it on: see what it asks for first' : 'Turn it on' });
    const open = h('button.st-pl-open', { type: 'button', 'data-testid': `pl-open-${p.id}`,
      'aria-label': `${nameOf(p)}: ${st.text}.${hearing(p) ? ` ${HEARING_WORDS}.` : ''} Open its page`, on: { click: () => openPage(p.id) } },
    h('span.st-pl-top', {},
      h('span.st-pl-name', { text: nameOf(p) }),
      h('span.st-pl-ver', { text: String(p.version || '') }),
      badge(p),
      hears(p, 'hears'),
      h('span.st-pl-state', { 'data-tone': st.tone, 'data-testid': `pl-state-${p.id}`, text: st.text })),
    h('span.st-pl-line', { 'data-tone': line.tone, 'data-light': line.light || null, 'data-testid': `pl-line-${p.id}`,
      text: line.text }),
    h('span.st-pl-chev', { 'aria-hidden': 'true', text: '›' }));
    return h('div.st-pl-row.st-pl-item', { role: 'listitem', 'data-id': p.id, 'data-state': st.state,
      'data-testid': `pl-row-${p.id}` }, open, sw, bars.has(p.id) ? barOf('row', p.id, `pl-row-bar-${p.id}`).el : null);
  }

  // ------------------------------------------------------------------------------------------------ its page
  /**
   * Settings › Plugins › <name>. Deep link: settings.js calls this (after the list loaded) for
   * openSettings({section: 'plugins/<id>'}).
   * @param {string} id
   * @param {{focus?:boolean}} [o]
   * @returns {Promise<boolean>}
   */
  async function openPage(id, o = {}) {
    if (!loaded) await refresh();
    const p = byId(id);
    if (!p || destroyed) return false;
    cancelLearn();
    // the row's button gets the focus back (looked up then: the list may have been redrawn meanwhile)
    const from = () => listEl.querySelector(`[data-testid="pl-open-${CSS.escape(id)}"]`);
    let pg = null;
    const sub = subpage.open(id, {
      title: nameOf(p), from, focus: o.focus !== false,
      render: (body) => {
        pg = buildPage(body, p);
        page = pg;
        return () => {
          if (page === pg) page = null;
          cancelLearn();
        };
      },
    });
    if (!sub || !pg) return false;
    pg.sub = sub;
    renderPage();
    loadForm(pg);
    loadSounds(pg);
    loadSongs(pg);
    loadLog(pg);
    return true;
  }

  function section(key, title, ...kids) {
    return h('section.st-section.st-pl-sec', { 'aria-label': title, 'data-testid': `pl-sec-${key}` },
      h('h2.st-h2', { text: title }), ...kids);
  }
  function buildPage(body, p) {
    const pg = { id: p.id, name: nameOf(p), body };
    pg.head = h('div.st-pl-head', { 'data-testid': 'pl-page-head' });
    pg.status = h('p.st-hint.st-pl-status', { role: 'status', 'aria-live': 'polite', 'data-testid': 'pl-page-status',
      text: '' });
    pg.state = h('div.st-pl-statebox');
    pg.formBox = h('div.st-pl-formbox');
    pg.formSec = section('settings', 'Settings', pg.formBox);
    pg.learnBox = h('div');
    pg.learnSec = section('learn', 'Pedal and MIDI buttons',
      h('p.st-hint', { text: 'Buttons it adds to MIDI Learn: press Learn, then a pedal, key or pad.' }), pg.learnBox);
    boxes.delete(`page:${p.id}`);
    pg.bar = barOf('page', p.id, 'pl-page-bar');
    pg.packBox = h('div.st-pl-packbox');
    pg.packSec = section('pack', 'Its sounds in My Samples', pg.packBox);
    pg.packSec.hidden = true;
    pg.soundsBox = h('div.st-pl-sounds');
    pg.soundsSec = section('sounds', 'Sounds', pg.soundsBox);
    pg.soundsSec.hidden = true;
    pg.songsBox = h('div.st-pl-songs');
    pg.songsSec = section('songs', 'Songs', pg.songsBox);
    pg.songsSec.hidden = true;
    pg.tabBox = h('div');
    pg.tabSec = section('sidebar', 'Perform’s sidebar', pg.tabBox);
    pg.permBox = h('div');
    pg.logBox = h('div');
    pg.auto = h('div');
    pg.manage = h('div.st-inline.st-pl-buttons');
    body.append(
      pg.head,
      section('status', 'Status', pg.status, pg.bar.el, pg.state),
      pg.packSec,
      pg.formSec,
      pg.soundsSec,
      pg.songsSec,
      pg.learnSec,
      section('permissions', 'Permissions', pg.permBox),
      pg.tabSec,
      section('log', 'Log', h('div.st-inline.st-pl-buttons', {},
        btn('Refresh', () => loadLog(pg), { 'data-testid': 'pl-logs-refresh' })), pg.logBox),
      section('manage', 'Update or remove', pg.auto, pg.manage));
    pg.formSec.hidden = true;
    return pg;
  }

  /** Everything on the page but the form and the log, from the latest list (live). */
  function renderPage() {
    const pg = page;
    if (!pg) return;
    const p = byId(pg.id);
    if (!p) return;
    pg.name = nameOf(p);
    pg.sub?.setTitle(pg.name);
    pg.status.textContent = status.textContent;
    // REAL22: the focus stays on its button through a redraw, as on the list (the form and the log keep their own)
    const at = document.activeElement;
    const mine = !!at && pg.body.contains(at) && !pg.formBox.contains(at) && !pg.logBox.contains(at)
      && !pg.soundsBox.contains(at) && !pg.songsBox.contains(at);
    const focused = mine ? at.dataset.testid || null : at === document.body ? pg.focusLater : null;
    pg.focusLater = null;
    const st = stateNow(p);
    const b = (text, on, key, extra = {}) => btn(text, on, { 'data-testid': `pl-${key}-${p.id}`, disabled: busy,
      ...extra });
    // header: who made it, where it came from
    fill(pg.head, 
      h('div.st-pl-top', {},
        h('span.st-pl-ver', { text: `Version ${String(p.version || '')}` }),
        h('span.st-pl-kind', { text: KIND_WORDS[p.kind] || '' }),
        badge(p)),
      h('div.st-pl-who', { text: [cleanPluginText(p.author, 100) ? `By ${cleanPluginText(p.author, 100)}` : '',
        p.id].filter(Boolean).join(' · ') }),
      p.description ? h('div.st-pl-desc', { text: cleanPluginText(p.description, 300) }) : null,
      // PLUGFOLDER (D66): a plugin added from a folder says so, plainly
      fromFolder(p) ? h(p.signed ? 'div.st-pl-desc' : 'div.st-pl-unsigned', { 'data-testid': `pl-folder-${p.id}`,
        text: p.signed ? FOLDER_SIGNED_LINE : FOLDER_LINE })
        : p.signed ? h('div.st-pl-desc', { 'data-testid': `pl-origin-${p.id}`, text: SIGNED_LINE })
          : h('div.st-pl-unsigned', { text: UNSIGNED_LINE }));
    // status: its state and why, Run / Stop, Enable / Disable
    const err = lastErrorOf(p);
    const blocked = blockedOf(p);
    const missing = missingOf(p);
    const upd = updateOf(p);
    const working = bars.has(p.id);
    const run = runOf(p);
    const codeKind = p.kind === 'importer' || p.kind === 'integration';
    const light = isObj(p.status) && p.state === 'running'
      ? h('span.st-pl-light', { 'data-light': cleanPluginText(p.status.state, 16), 'data-testid': `pl-light-${p.id}`,
        text: statusText(p) })
      : null;
    fill(pg.state, 
      h('div.st-pl-top', {},
        h('span.st-pl-state.st-pl-state-lead', { 'data-tone': st.tone, 'data-testid': `pl-page-state-${p.id}`,
          text: st.text }), hears(p, 'page-hears'), light),
      netLine(p),
      err ? h('div.st-pl-error', { 'data-testid': `pl-error-${p.id}`, text: `Last error: ${err}` }) : null,
      blocked ? h('div.st-pl-error', { 'data-testid': `pl-blocked-${p.id}`, text: `Can’t run: ${blocked}.` }) : null,
      missing.length ? h('div.st-pl-error', { 'data-testid': `pl-missing-${p.id}`,
        text: `Needs settings before it can run: ${missing.join(', ')}.` }) : null,
      upd && !working ? h('div.st-pl-desc', { 'data-testid': `pl-update-line-${p.id}`, text: upd.pending
        ? waitText(upd.version, waitsOf(upd), nameOf(p))
        : upd.needsApproval ? `Version ${cleanPluginText(upd.version, 32)} asks for more: ${upd.folder === true
          ? 'Update from folder' : 'Update'} shows what.`
          : `Version ${cleanPluginText(upd.version, 32)} is available.` }) : null,
      upd && !working && hasCatalog && upd.folder !== true ? h('div.st-inline.st-pl-buttons', {},
        b(upd.pending && upd.ready ? 'Update now' : 'Update', () => update(p, upd), 'update', { class: 'st-pl-primary',
          disabled: busy || isLocked(), title: isLocked() ? 'Perform is locked' : `Install version ${upd.version}` })) : null,
      goingIn(p) ? null : h('div.st-inline.st-pl-buttons', {},
        !codeKind || (blocked && !run.running) ? null : run.running
          ? b('Stop', () => act(() => api.stop(p.id), (r) => say(r.ok ? `${nameOf(p)} stopped.`
            : `Not stopped: ${errText(r)}.`)), 'stop')
          : b('Run', () => act(() => api.start(p.id), (r) => (r.ok ? sayStarting(p)
            : say(`Not started: ${errText(r)}.`))), 'run', { disabled: !run.can, title: run.why }),
        // WINDOW (API 1.2): the user's own way to a running plugin's window (Perform's tab has the same)
        p.state === 'running' && api.openWindow && isObj(p.permissions) && p.permissions.window === true
          ? b('Open window', () => act(() => api.openWindow(p.id), (r) => say(r.ok ? `${nameOf(p)}’s window is open.`
            : `Its window did not open: ${errText(r)}.`)), 'window') : null,
        // PLUGINS21: a withdrawn version can't run at all (PLUGFOLDER: unsigned no longer blocks)
        blocked && !p.enabled ? null : p.enabled ? b('Disable', () => setOn(p, false), 'disable')
          : b('Enable', () => setOn(p, true), 'enable', { class: 'st-pl-primary' })));
    // PLUGSOUNDS: the sampled sounds it brings
    const pack = packOf(p);
    pg.packSec.hidden = !pack;
    if (pack) {
      const l = packLine(pack, p.autoUpdate === true);
      fill(pg.packBox, h(l.bad ? 'div.st-pl-error' : 'div.st-pl-desc', { 'data-testid': `pl-pack-${p.id}`, text: l.text }),
        l.action && isObj(p.approved) ? h('div.st-inline.st-pl-buttons', {}, b(l.label, () => (l.action === 'replace' ? confirmReplace(p)
          : act(() => api.getSounds(p.id), (r) => r.ok || say(`Not got: ${errText(r)}.`))), 'pack-get')) : null);
    }
    // exports
    const ex = exportRows(p);
    pg.learnBox.replaceChildren(...(ex ? [ex] : []));
    pg.learnSec.hidden = !ex;
    // permissions: the sheet's own lines; the play switch; Disable keeps the approval (PL4 review N2)
    fill(pg.permBox, 
      permissionList(p, p.permissions, p.permissions, 'pl-page-perms'),
      isObj(p.approved) ? null : h('p.st-hint', { text: 'Not allowed yet: Enable shows this list and asks first.' }),
      playRow(p),
      h('p.st-hint', { 'data-testid': 'pl-perm-hint',
        text: 'Disable stops it from running. To take these permissions back, remove the plugin.' }));
    // PANELS seam: its tab in Perform's sidebar, shown or hidden (the sidebar's own layout, sidebarTabOf)
    const tab = tabRow(p);
    pg.tabBox.replaceChildren(...(tab ? [tab] : []));
    pg.tabSec.hidden = !tab;
    // update, update from folder, remove
    fill(pg.auto, ...autoRow(p));
    fill(pg.manage, 
      // PLUGFOLDER (D66): for everyone (was the developer's Reload)
      p.canReload && fromFolder(p) ? b('Update from folder', () => install(p.id), 'reload',
        { title: 'Copy it again from the folder it was added from' }) : null,
      b('Remove…', () => confirmRemove(p), 'remove', { class: 'danger' }));
    if (!focused) return;
    // Stop became Run (or Enable, Disable): the one in its place
    const swap = focused.replace(/^pl-(stop|run|enable|disable)-/, (m, k) => `pl-${{ stop: 'run', run: 'stop',
      enable: 'disable', disable: 'enable' }[k]}-`);
    const q = (t) => pg.body.querySelector(`[data-testid="${CSS.escape(t)}"]`);
    const to = q(focused) || q(swap);
    if (to && to.disabled) pg.focusLater = focused; // busy for the moment: at the next redraw
    else to?.focus({ preventScroll: true });
  }

  /**
   * SOUNDS (API 1.2, D71): the recordings a `sounds` plugin brought (with their credits) and the user's own, with Add
   * sounds… and Remove. Asked for with every list; drawn again only when something changed, so a button keeps its focus.
   */
  async function loadSounds(pg) {
    const p = byId(pg.id);
    if (!p || !api.sounds || !isObj(p.permissions) || p.permissions.sounds !== true) {
      pg.soundsSec.hidden = true;
      return;
    }
    const ask = pg.soundsAsk = (pg.soundsAsk || 0) + 1; // an older answer that comes late doesn't count
    let r;
    try {
      r = await api.sounds(p.id);
    } catch {
      return;
    }
    if (destroyed || page !== pg || ask !== pg.soundsAsk || !isObj(r) || !r.ok || !Array.isArray(r.sounds)) return;
    const sig = JSON.stringify([r, busy]);
    if (sig === pg.soundsSig) return;
    pg.soundsSig = sig;
    pg.soundsSec.hidden = false;
    const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
    const time = (s) => (s < 60 ? `${s < 9.95 ? s.toFixed(1) : Math.round(s)} s`
      : `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')} min`);
    // SOUNDFOLDER (D117): undefined where the app can't (an older one); null: none chosen
    const folder = isObj(r.folder) ? r.folder : null;
    const followed = new Set(folder && Array.isArray(folder.ids) ? folder.ids : []);
    const rowOf = (s) => {
      const label = cleanPluginText(s.label, 64) || s.id;
      const about = [Number(s.duration) > 0 ? time(Number(s.duration)) : '', mb(Number(s.bytes) || 0),
        followed.has(s.id) ? 'from your folder' : '',
        s.playing === true ? 'playing now' : ''].filter(Boolean).join(' · ');
      return h('div.st-row.st-pl-sound', { 'data-testid': `pl-sound-${s.id}` },
        h('div.st-label', {}, h('span', { text: label }),
          s.missing === true ? h('span.st-pl-error', { text: s.user === true
            ? 'Its file is gone. Remove it, then add it again.' : 'Its file is gone. Install the plugin again.' })
            : h('span.st-hint', { text: about }),
          s.credit ? h('span.st-hint', { 'data-testid': `pl-credit-${s.id}`, text: cleanPluginText(s.credit, 200) })
            : null),
        s.user === true && !followed.has(s.id) ? h('div.st-control', {}, btn('Remove', () => act(() => api.removeSound(p.id, s.id), (x) =>
          say(x.ok ? `Removed “${label}”.` : `Not removed: ${errText(x)}.`)), { 'data-testid': `pl-sound-remove-${s.id}`,
          'aria-label': `Remove ${label}`, disabled: busy })) : null);
    };
    const own = r.sounds.filter((s) => s.user === true);
    const theirs = r.sounds.filter((s) => s.user !== true);
    const at = pg.soundsBox.contains(document.activeElement) ? document.activeElement.dataset.testid : null;
    // D95: up to 320 of them: a long list is one line until it is opened; what is missing always shows
    const few = theirs.length <= SOUNDS_SHOWN ? theirs : theirs.filter((s) => s.missing === true);
    let fold = null;
    if (few !== theirs) {
      const rest = h('div');
      const draw = () => { if (!rest.childElementCount) rest.append(...theirs.filter((s) => s.missing !== true).map(rowOf)); };
      fold = h('details.st-howto', { open: pg.soundsOpen === true, 'data-testid': 'pl-sounds-fold' },
        h('summary', { text: `${theirs.length} recordings of its own, ${mb(theirs.reduce((n, s) => n + (Number(s.bytes) || 0), 0))}: `
          + 'what they are, and who made them' }), rest);
      fold.addEventListener('toggle', () => {
        pg.soundsOpen = fold.open;
        if (fold.open) draw();
      });
      if (pg.soundsOpen) draw();
    }
    fill(pg.soundsBox,
      ...few.map(rowOf), fold,
      theirs.length ? null : h('p.st-hint', { text: 'It came with no sounds of its own.' }),
      h('h3.st-h3', { text: 'Your sounds' }),
      ...own.map(rowOf),
      h('p.st-hint', { 'data-testid': 'pl-sounds-used', text: own.length
        ? `${mb(Number(r.used) || 0)} of ${mb(Number(r.quota) || 0)}. Worship Rig keeps its own copies, for this plugin only.`
        : 'Rain, waves, a room of people: add recordings of your own (WAV, AIFF, FLAC, M4A, MP3 or CAF, up to 15 minutes '
          + 'each). Worship Rig keeps its own copies, for this plugin only.' }),
      h('div.st-inline.st-pl-buttons', {}, btn('Add sounds…', () => act(() => api.addSounds(p.id), sayAdded),
        { 'data-testid': `pl-sounds-add-${p.id}`, disabled: busy }),
      r.folder === null ? btn('Follow a folder…', () => act(() => api.soundFolder(p.id, 'choose'), saidFolder),
        { 'data-testid': `pl-sounds-folder-${p.id}`, disabled: busy }) : null),
      folder ? folderBox(p, folder) : null);
    if (at) pg.soundsBox.querySelector(`[data-testid="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }

  /**
   * SONGMAKE (API 1.4): the songs in the library this plugin made, each with Remove (an Undo is in its message). Drawn
   * again only when something changed.
   */
  async function loadSongs(pg) {
    const p = byId(pg.id);
    const asks = !!p && isObj(p.permissions) && p.permissions.songs === true;
    const list = p && madeSongs ? madeSongs.list(p.id) : [];
    pg.songsSec.hidden = !asks && !list.length;
    if (pg.songsSec.hidden) return;
    let m;
    try {
      m = await madeSongs.load();
    } catch (err) {
      console.warn('[settings] plugin-songs.js could not load', err);
      return;
    }
    if (destroyed || page !== pg) return;
    const rows = madeSongs.list(pg.id).map((s) => ({ id: s.id, name: s.name, edited: m.isEdited(s),
      sets: madeSongs.setlistsOf(s.id) }));
    const sig = JSON.stringify([rows, busy]);
    if (sig === pg.songsSig) return;
    pg.songsSig = sig;
    const at = pg.songsBox.contains(document.activeElement) ? document.activeElement.dataset.testid : null;
    const remove = (s) => {
      const ok = madeSongs.remove(m, s.id);
      say(ok ? `Removed “${s.name}”.` : `Not removed: ${madeSongs.locked() ? 'Perform Lock is on'
        : 'the library could not be changed'}.`);
      loadSongs(pg);
    };
    fill(pg.songsBox,
      ...rows.map((s) => {
        const about = [s.edited ? 'changed by you' : '', s.sets ? `in ${s.sets} ${s.sets === 1 ? 'setlist' : 'setlists'}`
          : ''].filter(Boolean).join(' · ');
        return h('div.st-row.st-pl-song', { 'data-testid': `pl-song-${s.id}` },
          h('div.st-label', {}, h('span', { text: s.name }), about ? h('span.st-hint', { text: about }) : null),
          h('div.st-control', {}, btn('Remove', () => remove(s), { 'data-testid': `pl-song-remove-${s.id}`,
            'aria-label': `Remove ${s.name}`, disabled: busy })));
      }),
      h('p.st-hint', { 'data-testid': 'pl-songs-hint', text: rows.length
        ? 'Songs it made in your library. Once you change one, it only replaces it if you ask it to.'
        : 'It has no songs in your library.' }));
    if (at) pg.songsBox.querySelector(`[data-testid="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }
  const unsubSongs = madeSongs?.subscribe(() => { if (page) loadSongs(page); });

  /** What became of the files the user picked: each one Rig refused is named, with why. */
  /** SOUNDFOLDER (D117): the folder it follows: its name, what couldn't be used, look now, and let go. */
  function folderBox(p, f) {
    const name = cleanPluginText(f.name, 64) || 'Your folder';
    const no = (Array.isArray(f.failed) ? f.failed : []).filter(isObj);
    const b = (label, action, done) => btn(label, () => act(() => api.soundFolder(p.id, action), done),
      { 'data-testid': `pl-sfolder-${action}-${p.id}`, disabled: busy });
    return h('div', { 'data-testid': `pl-sfolder-${p.id}` },
      f.there === false ? h('p.st-pl-error', { text: `The folder “${name}” isn’t there. The sounds from it stay as they are.` })
        : h('p.st-hint', { text: `Follows the folder “${name}”: what you put in is added, what you take out goes.` }),
      ...no.slice(0, 5).map((x) => h('p.st-pl-error', { text:
        `“${cleanPluginText(x.name, 64)}” was not added: ${cleanPluginText(x.why, 200)}.` })),
      no.length > 5 ? h('p.st-pl-error', { text: `${no.length - 5} more were not added.` }) : null,
      h('div.st-inline.st-pl-buttons', {},
        b('Look now', 'look', (r) => say(r.ok ? '' : `Not done: ${errText(r)}.`)),
        b('Another folder…', 'choose', saidFolder),
        b('Stop following', 'leave', (r) => say(r.ok ? 'The sounds stay. You can remove them one by one.' : `Not done: ${errText(r)}.`))));
  }
  function saidFolder(r) {
    return say(r.ok || r.cancelled ? '' : `Not done: ${errText(r)}.`);
  }

  function sayAdded(r) {
    if (r.cancelled) return say('');
    if (!r.ok) return say(`Not added: ${errText(r)}.`);
    const n = Array.isArray(r.added) ? r.added.length : 0;
    const no = (Array.isArray(r.failed) ? r.failed : []).filter(isObj);
    return say([n ? `Added ${n} ${n === 1 ? 'sound' : 'sounds'}.` : '',
      ...no.slice(0, 5).map((f) => `“${cleanPluginText(f.name, 64)}” was not added: ${cleanPluginText(f.why, 200)}.`),
      no.length > 5 ? `${no.length - 5} more were not added.` : ''].filter(Boolean).join(' '));
  }

  /** A `panel` plugin's "Tab in Perform's sidebar" (PANELS, PANEL.md): the switch once the sidebar has its tab. */
  function tabRow(p) {
    if (!sidebarTab || !isObj(p.permissions) || p.permissions.panel !== true) return null;
    const mid = panelModuleOf(p.id);
    let has = false;
    try {
      has = sidebarTab.has(mid);
    } catch {
      has = false;
    }
    if (!has) {
      return h('p.st-hint', { 'data-testid': `pl-tab-later-${p.id}`,
        text: 'It adds a tab to Perform’s sidebar while it is on. Show or hide it here once it is on.' });
    }
    const shown = sidebarTab.shown(mid);
    const id = `st-pl-tab-${p.id}`;
    return h('div.st-row', {},
      h('div.st-label', {}, h('span', { id, text: 'Tab in Perform’s sidebar' }),
        h('span.st-hint', { text: 'The same as ⋯ on the sidebar.' })),
      h('div.st-control', {}, h('button.toggle', { type: 'button', 'aria-pressed': String(shown),
        'aria-labelledby': id, class: shown ? 'on' : null, 'data-testid': `pl-tab-${p.id}`, on: { click: () => {
          sidebarTab.set(mid, !shown);
          renderPage();
        } } }, h('span.toggle-led', { 'aria-hidden': 'true' }),
      h('span.toggle-text', { text: shown ? 'Shown' : 'Hidden' }))));
  }

  // ------------------------------------------------------------------------------------------------ Available
  const AVAIL = {
    install: 'Install', installed: 'Installed', update: 'Update', older: 'A newer version is installed',
    folder: 'Added from a folder',
  };
  async function loadCatalog(refresh) {
    if (!hasCatalog) return;
    catVersions = versions();
    if (refresh) {
      cat = { ...cat, fetching: true };
      renderAvailable();
    }
    let r;
    try {
      r = await api.catalog(refresh === true);
    } catch (err) {
      r = { ok: false, error: { message: String((err && err.message) || err) } };
    }
    if (destroyed) return;
    cat = {
      available: r && Array.isArray(r.available) ? r.available.filter(isObj) : [],
      off: !!(r && r.off), fetching: false, installing: r && Array.isArray(r.installing) ? r.installing : [],
      work: r && isObj(r.work) ? r.work : null,
      error: r && isObj(r.error) ? r.error : r && r.ok === false ? { message: String(r.error || 'no answer') } : null,
    };
    loadedCatalog = true;
    for (const a of cat.available) {
      if (cat.work) followWork(a.id, cat.work[a.id] || null);
      else if (cat.installing.includes(a.id)) bars.has(a.id) || bars.set(a.id, null); // it doesn't say what is done
      else if (bars.get(a.id) === null) bars.delete(a.id);
    }
    render(); // the open page's line about updates too (PLUGAUTO)
    // one is on its way by itself: nobody tells the page when it is here, waits for the user or failed, so it asks
    clearTimeout(catTimer);
    if (cat.installing.length && watching) catTimer = setTimeout(() => watching && loadCatalog(false), INSTALLING_MS);
  }

  const offerOf = (id) => cat.available.find((a) => a.id === id) || null;
  function availRow(a) {
    const id = String(a.id || '');
    const state = ['install', 'installed', 'update', 'older', 'needs-rig', 'folder'].includes(a.state) ? a.state
      : 'install';
    const needs = state === 'needs-rig';
    const working = bars.has(id);
    const summary = Array.isArray(a.permissionsSummary) ? a.permissionsSummary.map((t) => cleanPluginText(t, 200))
      .filter(Boolean) : [];
    const here = byId(id);
    const canAct = state === 'install' || state === 'update';
    const label = needs ? `Needs Worship Rig ${cleanPluginText(a.minRig, 16)}` : AVAIL[state];
    return h('div.st-pl-row.st-pl-offer', { role: 'listitem', 'data-id': id, 'data-state': state,
      'data-testid': `pl-avail-${id}`, 'aria-disabled': needs ? 'true' : null },
    h('div.st-pl-offer-main', {},
      h('div.st-pl-top', {},
        h('span.st-pl-name', { text: cleanPluginName(a.name) }),
        h('span.st-pl-ver', { text: cleanPluginText(a.version, 32) }),
        h('span.st-pl-kind', { text: KIND_WORDS[a.kind] || '' }),
        h('span.st-pl-badge.st-pl-signed', { text: 'Signed', title: SIGNED_LINE })),
      a.description ? h('div.st-pl-desc', { text: cleanPluginText(a.description, 300) }) : null,
      isObj(a.soundPack) ? h('div.st-pl-desc', { 'data-testid': `pl-avail-sounds-${id}`,
        text: `Comes with its own sounds: ${sizeText(a.soundPack.size)} for My Samples, if you want them.` }) : null,
      summary.length ? h('ul.st-pl-perms.st-pl-summary', {}, ...summary.map((t) => h('li', { text: t }))) : null),
    working ? barOf('avail', id, `pl-avail-bar-${id}`).el : btn(label, () => (state === 'update' && here && updateOf(here)
      ? update(here, updateOf(here)) : install(null, { id, name: a.name, version: a.version, update: state === 'update', size: a.size,
        sounds: soundsComing(a, here) })),
      { 'data-testid': `pl-avail-btn-${id}`, disabled: busy || !canAct || (state === 'update' && isLocked()),
        class: canAct ? 'st-pl-primary' : null,
        title: needs ? `This plugin needs Worship Rig ${a.minRig} or later. Update Worship Rig first.`
          : state === 'folder' ? 'You added a plugin with this id from a folder. Remove it first to install this '
            + 'one.' : null }));
  }

  function renderAvailable() {
    if (!hasCatalog || destroyed) return;
    checkBtn.disabled = busy || cat.fetching || cat.off;
    const rows = cat.available.map(availRow);
    let line = '';
    if (cat.fetching) line = 'Reading the catalogue…';
    else if (cat.off) {
      line = os('Update checks are off (Settings › Mac › Updates), so the catalogue isn’t read. Turn them on to see and '
        + 'update plugins.');
    } else if (cat.error && cat.error.code !== 'unsupported') {
      line = `The catalogue couldn’t be read: ${cleanPluginText(cat.error.message, 200)}.`;
    }
    if (!rows.length && !cat.fetching && !cat.off) {
      rows.push(h('p.st-hint', { 'data-testid': 'pl-avail-empty', text: 'Nothing to show yet.' }));
    }
    availStatus.textContent = line;
    availList.replaceChildren(...rows);
  }

  // REAL22: a redraw replaces the buttons, and a plugin that is retrying a connection changes its status every second
  // or two: one that landed between a press and its release took the click with it (Stop did nothing). No redraw while
  // a press is down on this module; it comes right after (or after PRESS_MAX, should the release never be seen)
  let pressed = 0; // the timer, while a press is down
  let late = false;
  const release = () => {
    clearTimeout(pressed);
    pressed = 0;
    if (!late) return;
    late = false;
    render();
  };
  const onPress = (e) => {
    if (e.button !== 0 || !(el.contains(e.target) || (page && page.body.contains(e.target)))) return;
    clearTimeout(pressed);
    pressed = setTimeout(release, PRESS_MAX);
  };
  const onRelease = () => {
    if (!pressed) return;
    clearTimeout(pressed);
    pressed = setTimeout(release, 0); // after the click, which comes right behind pointerup
  };
  document.addEventListener('pointerdown', onPress, true);
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, onRelease, true);

  function render() {
    if (destroyed) return;
    if (pressed) {
      late = true;
      return;
    }
    safe.hidden = !data.safeStart;
    devLine.hidden = !data.developer;
    installBtn.disabled = busy; // PLUGFOLDER (D66): for everyone
    pausedLine.hidden = !data.paused;
    pauseBtn.disabled = busy;
    pauseBtn.textContent = data.paused ? 'Resume plugins' : 'Pause all plugins';
    pauseBtn.setAttribute('aria-pressed', String(data.paused));
    // keep the focus on the row it was on (a redraw replaces the buttons)
    const focused = listEl.contains(document.activeElement) ? document.activeElement.dataset.testid : null;
    const rows = data.plugins.map(row);
    for (const [id, why] of Object.entries(data.problems)) {
      rows.push(h('div.st-pl-row.st-pl-broken', { role: 'listitem', 'data-id': id, 'data-state': 'broken',
        'data-testid': `pl-row-${id}` },
      h('div.st-pl-top', {}, h('span.st-pl-name', { text: cleanPluginText(id, 64) }),
        h('span.st-pl-state', { 'data-tone': 'bad', text: 'Can’t load' })),
      h('div.st-pl-error', { text: cleanPluginText(why, 300) }),
      h('div.st-inline.st-pl-buttons', {}, btn('Remove…', () => confirmRemove(null, { id }),
        { class: 'danger', disabled: busy, 'data-testid': `pl-remove-${id}` }))));
    }
    if (!rows.length) {
      rows.push(h('p.st-hint', { 'data-testid': 'pl-empty', text: hasCatalog
        ? 'No plugins yet. Install one from Available, or add one from a folder.'
        : 'No plugins yet. Add one from a folder.' }));
    }
    listEl.replaceChildren(...rows);
    drawn = [...bars.keys()].join('\n');
    if (focused) listEl.querySelector(`[data-testid="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    renderAvailable();
    renderPage();
  }

  render();
  refresh();
  loadCatalog(true); // PLUGINS21: the catalogue is read when Settings › Plugins opens (only if update checks are on)
  return {
    el,
    refresh,
    openPage,
    /** SETTINGS2: the category's summary ('' until the list has loaded). */
    summary: () => (loaded ? pluginsSummary(data) : ''),
    /** settings.js: the Plugins category was shown (state may have changed while it was hidden). */
    shown: () => {
      watch(true);
      loadCatalog(true);
      return refresh();
    },
    /** settings.js: another category was shown, or Settings closed: no more pushes (PL4 review N9). */
    hidden: () => {
      cancelLearn();
      watch(false);
    },
    close: () => {
      cancelLearn();
      closeOverlay();
    },
    destroy() {
      destroyed = true;
      clearTimeout(catTimer);
      clearTimeout(waitTimer);
      watch(false);
      unsub();
      unbar();
      unsubSongs?.();
      unlearn();
      if (learning && learn) learn.cancel();
      window.removeEventListener('keydown', onKey);
      clearTimeout(pressed);
      document.removeEventListener('pointerdown', onPress, true);
      for (const t of ['pointerup', 'pointercancel']) document.removeEventListener(t, onRelease, true);
      if (ownsFlag) document.documentElement.removeAttribute('data-gb-import');
      overlay.remove();
    },
  };
}
