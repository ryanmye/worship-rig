// PANELS (Rig 2.2, plugin API 1.1; rigbuild/playnotes/PANEL.md): the main page's side of plugin panels. Native Mac
// app only (main.js installs it only there: plugins run on the Mac; the iPad app and the phone / laptop remote never
// get a plugin tab). Swift (native/apple/Sources/Shared/RigPluginPanels.swift) talks to it through __rigShell:
//
//   __rigShell.pluginPanels(list)        the tabs: every enabled plugin with a panel {id, title, name, state,
//                                        canStart, why} (pushed when it changes)
//   __rigShell.pluginPanel(id, msg)      {op:'set', items} | {op:'update', item}: what the plugin's panel.set /
//                                        panel.update became after Swift's checks (checked and cleaned again here)
//   rigShell pluginPanels                asked at start, and when a panel comes for a tab
//                                        not listed yet (REAL22): the tabs and each running panel's items
//   rigShell pluginPanelInput {id, item, value}   the user's input (Swift sends the plugin panel.input)
//   rigShell pluginPanelShown {id, shown}         the tab shows / hides (Swift sends panel.shown)
//   rigShell pluginPanelStart {id}                the tab's Start (the same start as Settings › Plugins')
//   rigShell pluginWindowOpen {id}                the tab's Open window (API 1.2; RigPluginWindows.swift)
//
// Each tab is a sidebar module (views/v6/sidebar/plugin-panel.js) added to the mounted v6 Perform's sidebar
// (sidebar.js addModule: a new one at the end, shown; a known one back in its place) and taken away when the plugin
// is disabled or removed (removeModule: its place and shown / hidden choice are kept for a reinstall). A remount of
// the views (__rig.mountViews) gets them again: `attach()`.
import {
  checkPanelItems, acceptPanelInput, cleanPanelTab, panelModuleId,
} from './shared/plugin-panel.js';
import { pluginPanelModule } from './views/v6/sidebar/plugin-panel.js';

/**
 * Start the plugin panels on this page.
 * @param {{rig:object, shell:object, sidebar:() => (object|null), log?:(msg:string, e?:*) => void}} o
 *   `shell`: window.__rigShell (its call(), and where the two push hooks go); `sidebar()`: the mounted v6 Perform's
 *   sidebar (null while none is mounted)
 * @returns {{attach():void, entries():object[], destroy():void}|null}  null outside the native Mac app
 */
export function installPluginPanels(o) {
  const { rig, shell } = o || {};
  const runs = rig && (rig.platform === 'macos' || rig.platform === 'windows');
  if (!runs || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') {
    return null;
  }
  const log = o.log || ((m, e) => console.warn(`[plugins] ${m}`, e ?? ''));
  /** plugin id → {id, tab, items, subs:Set, module, input, start, shown, subscribe} */
  const entries = new Map();
  let attachedTo = null;
  const call = (m, b) => {
    try {
      return Promise.resolve(shell.call(m, b)).catch((e) => {
        log(`${m} failed`, e);
        return null;
      });
    } catch (e) {
      log(`${m} failed`, e);
      return Promise.resolve(null);
    }
  };
  const notify = (e, change) => {
    for (const fn of [...e.subs]) {
      try {
        fn(change);
      } catch (err) {
        log('a panel failed to draw', err);
      }
    }
  };
  const entry = (tab) => {
    const e = {
      id: tab.id, tab, items: null, subs: new Set(), module: null, shownNow: false,
      subscribe(fn) {
        e.subs.add(fn);
        return () => e.subs.delete(fn);
      },
      input(item, value) {
        if (e.tab.state !== 'running') return;
        const r = acceptPanelInput(e.items, item, value);
        if (!r) return;
        e.items = r.items; // drawn at once (PANEL.md); the plugin confirms or corrects it with panel.update
        const body = { id: e.id, item };
        if ('value' in r.data) body.value = r.data.value; // as accepted: clamped, 1.45 and not 1.4500000000000002
        call('pluginPanelInput', body);
      },
      start: () => call('pluginPanelStart', { id: e.id }),
      openWindow: () => call('pluginWindowOpen', { id: e.id }).then((r) => {
        if (!r || r.ok !== true) log(`${e.id}: its window did not open: ${r && r.error}`);
      }),
      shown(on) {
        if (e.shownNow === !!on) return;
        e.shownNow = !!on;
        call('pluginPanelShown', { id: e.id, shown: !!on });
      },
    };
    return e;
  };

  const sidebar = () => {
    try {
      return o.sidebar?.() || null;
    } catch {
      return null;
    }
  };
  /** Put `e`'s module on the sidebar (again, after a title change or a remount). */
  const place = (e, sb) => {
    if (!sb) return;
    e.module = pluginPanelModule(e);
    sb.addModule(e.module);
  };
  /** The tabs from the Mac: new ones added, gone ones taken away, the rest redrawn. */
  function setTabs(list) {
    const next = new Map();
    for (const raw of Array.isArray(list) ? list : []) {
      const t = cleanPanelTab(raw);
      if (t && !next.has(t.id)) next.set(t.id, t);
    }
    const sb = sidebar();
    for (const [id, e] of entries) {
      if (next.has(id)) continue;
      entries.delete(id);
      e.shown(false);
      sb?.removeModule(panelModuleId(id));
    }
    for (const [id, t] of next) {
      let e = entries.get(id);
      if (!e) {
        e = entry(t);
        entries.set(id, e);
        place(e, sb);
        continue;
      }
      const relabel = e.tab.title !== t.title || e.tab.name !== t.name;
      if (t.state !== 'running') e.items = null; // a new run starts with no panel (PANEL.md)
      e.tab = t;
      if (relabel && sb) {
        sb.removeModule(panelModuleId(id));
        place(e, sb);
      } else notify(e, { op: 'tab' });
    }
  }
  /** One panel.set / panel.update from the Mac. */
  function panelMsg(id, msg) {
    const e = entries.get(id);
    if (!msg || typeof msg !== 'object') return;
    if (!e) {
      // REAL22: a plugin that starts fast draws before the list that names its tab gets here (the Mac sends the list
      // at most every 0.1 s, the panel at once). Dropped, its tab said "Waiting for …" until the next run: ask for
      // the tabs and panels as they stand instead
      if (msg.op === 'set') ask();
      return;
    }
    if (msg.op === 'set') {
      const r = checkPanelItems(msg.items);
      if (!r.ok) return log(`a panel from ${id} was refused here too: ${r.message}`);
      e.items = r.items;
      if (e.tab.state !== 'running') e.tab = { ...e.tab, state: 'running', canStart: false, why: '' };
      notify(e, { op: 'set' });
    } else if (msg.op === 'update' && msg.item && typeof msg.item.id === 'string' && Array.isArray(e.items)) {
      // the Mac sends the whole item as it now stands: it takes the old one's place (same id and type), and the
      // list is checked whole again
      const it = msg.item;
      let found = null;
      const swap = (x) => {
        if (x.id !== it.id) return x;
        found = x;
        return it;
      };
      const list = e.items.map((x) => (Array.isArray(x.items) ? { ...swap(x), items: x.items.map(swap) } : swap(x)));
      if (!found || found.type !== it.type) return undefined;
      const r = checkPanelItems(list);
      if (!r.ok) return log(`a panel update from ${id} was refused here too: ${r.message}`);
      e.items = r.items;
      const item = r.items.flatMap((x) => [x, ...(x.items || [])]).find((x) => x.id === it.id);
      notify(e, { op: 'update', item });
    }
    return undefined;
  }

  shell.pluginPanels = (list) => setTabs(list);
  shell.pluginPanel = (id, msg) => panelMsg(id, msg);
  /** The tabs and the panels already drawn, from the Mac. */
  function ask() {
    call('pluginPanels').then((r) => {
      if (!r || !Array.isArray(r.panels)) return;
      setTabs(r.panels);
      const items = r.items && typeof r.items === 'object' ? r.items : {};
      for (const [id, list] of Object.entries(items)) if (entries.has(id)) panelMsg(id, { op: 'set', items: list });
    });
  }
  ask(); // a page that (re)loads

  return {
    /** The views were (re)mounted: every tab onto the new sidebar. */
    attach() {
      const sb = sidebar();
      if (!sb || sb === attachedTo) return;
      attachedTo = sb;
      for (const e of entries.values()) place(e, sb);
    },
    /** For tests: the entries as they stand. */
    entries: () => [...entries.values()].map((e) => ({ id: e.id, tab: { ...e.tab }, items: e.items })),
    destroy() {
      const sb = sidebar();
      for (const e of entries.values()) sb?.removeModule(panelModuleId(e.id));
      entries.clear();
      if (shell.pluginPanels) delete shell.pluginPanels;
      if (shell.pluginPanel) delete shell.pluginPanel;
    },
  };
}
