// Settings › Plugins (lane PL4; PLUGINS-PROPOSAL §5 "Distribution and UI", §4.3 the developer switch, §4.5; D58 /
// D60 / D61). The Mac app only: settings.js imports this module only when window.rig.plugins exists
// (app/js/plugin-host/rig-plugins.js, which Swift injects). PLUGINS21 (2.1, D65): for everyone, in two parts:
//   Installed     as below, with a Signed / Unsigned badge, an Update button when the catalogue has a newer version,
//                 and the reason a plugin can't run at all (a withdrawn version).
//   Available     the signed catalogue (rig.plugins.catalog): name, version, what it does and asks for, and Install
//                 (or Installed / Update / a newer one installed / "Needs Worship Rig x", greyed). Install downloads
//                 and checks it in Swift, installs it disabled, then the permission sheet opens.
// PLUGFOLDER (2.1.x, D66): "Add a plugin from a folder" (Choose folder…) is for everyone, and a plugin added that
// way says so ("not checked by Worship Rig") on its row and sheet and has Update from folder. The developer switch
// (`list().developer`) now only turns on the Web Inspector for plugin pages.
//
//   Installed     one row per plugin: name, version, id, kind, Unsigned, its state (running / stopped / suspended /
//                 stopped after crashing / disabled, and the moments between), the last error, its own status light,
//                 and Enable / Disable, Run / Stop, Update from folder, Settings, Permissions, Logs, Remove. Folders
//                 that failed to load are listed with why, and Remove.
//   Add a plugin from a folder (Choose folder…)   the native panel; the copy and its hashes run off the main thread
//                 (PL2 review N7); the plugin lands disabled (S1) and the permission sheet opens: every permission in
//                 plain words, and nothing is enabled until Enable. An upgrade's sheet lists only what is new (§5
//                 flow 3); one that asks for nothing new is enabled again quietly if it was enabled.
//   Settings      a form drawn from the manifest's settings (api.md §5): secrets are write-only (a password box that
//                 is always empty, "Saved" or "Not set", and Clear); the host keeps them in the Keychain.
//   Remove        asks first; the plugin's files, data and settings go, what it added to My Samples / My Pads / patch
//                 packs stays (§5 flow 4).
//   Logs          the plugin's recent log lines, cleaned and redacted by the host, cleaned again here.
//   Safe start    (⌥ at launch, or RigPluginsOff) a line saying plugins were not started automatically.
//   Lane PL7 (the integration kind):
//   Pause all     stops every running integration; none starts and no export fires until Resume (RigPlugins
//                 pauseAll; kept for this launch only).
//   Connections   a running integration's line: sockets open and connecting, the last address it reached (the
//                 checked one: pl7-security-midway S4), and the broker's last refusal.
//   Pedal & MIDI  an integration's `exports`, each with Learn / Clear: a learned note or CC on
//                 `plugin:<id>:<name>` (shared/learn.js) makes controller.js ask the host for action.invoke.
// The overlay (sheet, form, logs, confirm) sets data-gb-import on <html> while open: the flag settings.js, main.js and
// the v6 Settings read as "a panel over Settings owns Esc", so Esc closes the overlay only.
import { cleanPluginName, cleanPluginText } from '../shared/plugin-text.js';
import { permissionLines, addedPermissions, stateOf, lastErrorOf, fieldInput, parseField, UNSIGNED_LINE,
  SIGNED_LINE, FOLDER_LINE, FOLDER_SIGNED_LINE, countText } from '../shared/plugin-sheet.js';

const KIND_WORDS = { importer: 'Importer', integration: 'Integration', content: 'Content pack' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

/**
 * @param {{plugins: object, h: Function, btn: Function, host: HTMLElement, toast?: Function, learn?: object}} d
 *   plugins: window.rig.plugins; host: the Settings dialog (the overlay covers it); learn (lane PL7, from
 *   settings.js): {start(id), cancel(), clear(id), mapping(id), text(m), subscribe(cb), messages}
 * @returns {{el: HTMLElement, refresh: Function, shown: Function, hidden: Function, close: Function,
 *   destroy: Function}}
 */
export function mountPlugins(d) {
  const { plugins: api, h, btn, host } = d;
  const toast = typeof d.toast === 'function' ? d.toast : () => {};
  const learn = isObj(d.learn) && typeof d.learn.start === 'function' ? d.learn : null;
  let data = { plugins: [], problems: {}, safeStart: false, paused: false, developer: false };
  // PLUGINS21: the catalogue (Available), as rig.plugins.catalog last answered
  let cat = { available: [], off: false, error: null, fetching: false, installing: [] };
  const hasCatalog = typeof api.catalog === 'function' && typeof api.installAvailable === 'function';
  let learning = null; // the export control id waiting for a note / CC
  let busy = false;
  let destroyed = false;
  let loadSeq = 0;

  const status = h('p.st-hint.st-pl-status', { role: 'status', 'aria-live': 'polite', 'data-testid': 'pl-status' });
  const say = (text) => {
    status.textContent = text;
  };
  // PLUGFOLDER (D66): for everyone, its own section under Installed
  const installBtn = btn('Choose folder…', () => install(), { 'data-testid': 'pl-install', class: 'st-pl-primary',
    title: 'Pick a plugin’s folder (the one with manifest.json inside) to copy it into Worship Rig' });
  const folderEl = h('div.st-pl-folder', { 'data-testid': 'pl-folder-section' },
    h('h3.st-h3', { text: 'Add a plugin from a folder' }),
    h('p.st-hint', { text: 'Got a plugin as a folder? Choose that folder (the one with manifest.json inside) and '
      + 'Worship Rig copies it in. It stays off until you allow it.' }),
    h('p.st-pl-unsigned', { 'data-testid': 'pl-folder-warning', text: 'Plugins from a folder aren’t checked by '
      + 'Worship Rig. Only add plugins you trust.' }),
    h('div.st-inline.st-pl-actions', {}, installBtn));
  // lane PL7: Pause all plugins (PLUGINS-PROPOSAL §4.1, Q3): the integrations stop, and stay stopped until Resume
  const pauseBtn = btn('Pause all plugins', () => pauseAll(), { 'data-testid': 'pl-pause',
    title: 'Stop every running integration; none starts and no pedal fires one until you resume' });
  const pausedLine = h('p.st-pl-safe', { 'data-testid': 'pl-paused', hidden: true,
    text: 'Paused: no integration runs and no pedal or MIDI button reaches one until you resume.' });
  const safe = h('p.st-pl-safe', { 'data-testid': 'pl-safe-start', hidden: true,
    text: 'Safe start: plugins were not started automatically this time (⌥ was held at launch, or RigPluginsOff is '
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
    h('h3.st-h3', { text: 'Available' }),
    h('p.st-hint', { text: 'Plugins from Worship Rig’s catalogue. Each is signed, and checked again on your Mac '
      + 'before it installs.' }),
    h('div.st-inline.st-pl-actions', {}, checkBtn), availStatus, availList) : null;
  const el = h('section.st-section.st-plugins', { 'aria-label': 'Plugins', 'data-section': 'plugins',
    'data-testid': 'settings-plugins' },
  h('h2.st-h2', { text: 'Plugins' }),
  intro,
  devLine,
  safe,
  pausedLine,
  typeof api.pauseAll === 'function' ? h('div.st-inline.st-pl-actions', {}, pauseBtn) : null,
  status,
  h('h3.st-h3', { text: 'Installed', 'data-testid': 'pl-installed-h' }),
  listEl,
  folderEl,
  availEl);
  intro.textContent = 'Each plugin runs in its own sandbox and can do only what you allowed on its permission sheet. '
    + 'Audio never depends on a plugin.';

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
  let overlayKind = null; // sheet | settings | logs | remove | permissions
  let overlayId = null;
  /** The open settings form's rows ({id, rows}), so a change from elsewhere (a panel's settings.set) shows in it. */
  let formRows = null;
  let ownsFlag = false;
  let prevFocus = null;

  function openOverlay(kind, id, title) {
    overlayKind = kind;
    overlayId = id;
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
    overlayId = null;
    formRows = null;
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
    if (!f.length) return e.preventDefault();
    if (e.shiftKey && document.activeElement === f[0]) {
      e.preventDefault();
      f[f.length - 1].focus();
    } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
      e.preventDefault();
      f[0].focus();
    }
  });

  // ------------------------------------------------------------------------------------------------ data
  const byId = (id) => data.plugins.find((p) => p.id === id) || null;
  const nameOf = (p) => cleanPluginName(p && p.name);
  const errText = (r) => cleanPluginText((r && r.error) || 'no answer', 300);

  async function refresh() {
    const seq = ++loadSeq;
    let r;
    try {
      r = await api.list();
    } catch (err) {
      r = { error: String((err && err.message) || err) };
    }
    if (destroyed || seq !== loadSeq) return;
    if (!r || r.error || !Array.isArray(r.plugins)) {
      say(`Plugins could not be listed: ${errText(r)}.`);
      return;
    }
    data = { plugins: r.plugins, problems: isObj(r.problems) ? r.problems : {}, safeStart: r.safeStart === true,
      paused: r.paused === true, developer: r.developer === true };
    render();
    if (overlayKind === 'logs' && overlayId) showLogs(overlayId, true);
    if (overlayKind === 'settings' && formRows && formRows.id === overlayId) syncForm(formRows);
  }
  /**
   * PANELS (2.2, PANEL.md settings.set): a plugin's panel can write its own settings, so the panel and this form stay
   * one source of truth: an open form takes the stored values again. A box the user has changed since it was drawn
   * keeps what they typed (Save then writes theirs); secrets are never sent to the page, so they are left alone.
   */
  async function syncForm(form) {
    let r;
    try {
      r = await api.settings(form.id);
    } catch {
      return;
    }
    if (destroyed || formRows !== form || overlayKind !== 'settings' || overlayId !== form.id) return;
    if (!r || !r.ok || !isObj(r.values)) return;
    for (const x of form.rows) x.sync(r.values[x.key]);
  }
  const unsub = api.onChange(() => {
    if (el.isConnected && !el.closest('[hidden]')) refresh();
  });
  // PL4 review N9: Swift pushes changes only while this category is on show (settings.js calls shown / hidden)
  let watching = false;
  const watch = (on) => {
    if (watching === on || typeof api.watch !== 'function') return;
    watching = on;
    Promise.resolve(api.watch(on)).catch(() => {});
  };
  watch(true); // mounted when the category is first shown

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

  // ------------------------------------------------------------------------------------------------ lane PL7
  async function pauseAll() {
    const on = !data.paused;
    await act(() => api.pauseAll(on), (r) => say(!r.ok ? `Not changed: ${errText(r)}.` : on
      ? 'Plugins paused: the integrations stopped. Run starts one again once you resume.'
      : 'Plugins resumed. Nothing restarted by itself: Run starts an integration.'));
  }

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
    if (!ex.length || !learn || !p.enabled || !approved) return null;
    return h('div.st-pl-exports', { 'data-testid': `pl-exports-${p.id}` },
      h('div.st-pl-sub', { text: 'Pedal and MIDI buttons' }),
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
      }));
  }

  /**
   * PLAYNOTES (API 1.1): an approved `play` integration's "Keep playing quietly while I play" (off: it stops when the
   * player plays, the default; on: it goes on under the player at velocity 40 at most). PANIC and Pause all always
   * stop it. Rig keeps the choice (RigPluginStore.playUnder), not the plugin.
   */
  function playRow(p) {
    const approved = isObj(p.approved) && p.approved.play === true;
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
    let verb = from ? (from.update ? 'Updated' : 'Installed') : reloadId ? 'Updated' : 'Added';
    say(from ? `Downloading ${cleanPluginName(from.name)} ${cleanPluginText(from.version, 32)} and checking its `
      + 'signature…' : reloadId ? `Updating ${nameOf(byId(reloadId))} from its folder…`
      : 'Choose the plugin’s folder. Copying it can take a moment.');
    busy = true;
    render();
    let r;
    try {
      // PLUGINS21: from the catalogue (Available's Install, Installed's Update): Swift downloads and checks it
      r = from ? await api.installAvailable(from.id) : reloadId ? await api.reload(reloadId) : await api.install();
    } catch (err) {
      r = { ok: false, error: String((err && err.message) || err) };
    }
    if (from) loadCatalog(false);
    busy = false;
    if (destroyed) return;
    if (!r || r.cancelled) {
      say('');
      render();
      return;
    }
    if (!r.ok) {
      say(`Not installed: ${errText(r)}.`);
      render();
      return;
    }
    await refresh();
    const p = byId(r.id);
    if (!p) return;
    const prev = before.get(p.id);
    if (!from && !reloadId && prev) verb = 'Updated'; // a newer copy of a plugin already added from a folder
    const added = addedPermissions(p.approved, p.permissions);
    if (isObj(p.approved) && !Object.keys(added).length) {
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
      say(`${verb} ${nameOf(p)} ${p.version}. It asks for nothing new.${after}`);
      await refresh();
      return;
    }
    say(`${verb} ${nameOf(p)} ${p.version}. It stays off until you allow it.`);
    openSheet(p, { restart: !!(prev && prev.state === 'running') });
  }

  // ------------------------------------------------------------------------------------------------ the sheet
  // PLUGFOLDER: where a plugin came from, in its words (a host without `fromFolder` keeps the 2.1.0 lines)
  const fromFolder = (p) => p.fromFolder === true;
  const unsignedLine = (p) => (fromFolder(p) ? FOLDER_LINE : UNSIGNED_LINE);
  const signedLine = (p) => (fromFolder(p) ? FOLDER_SIGNED_LINE : SIGNED_LINE);
  function permissionList(p, perms, full) {
    const lines = permissionLines(perms, p.kind, full, p.settings);
    return h('ul.st-pl-perms', { 'data-testid': 'pl-perms' },
      ...lines.map((l) => h('li', { 'data-perm': l.key, text: l.text })));
  }

  function openSheet(p, { restart = false } = {}) {
    const upgrade = isObj(p.approved);
    const added = addedPermissions(p.approved, p.permissions);
    const n = permissionLines(added, p.kind, p.permissions, p.settings).filter((l) => l.key !== 'none').length;
    openOverlay('sheet', p.id, `Allow ${nameOf(p)}?`);
    oBody.replaceChildren(
      h('p.st-pl-who', { text: `${nameOf(p)} ${p.version} · ${cleanPluginText(p.author, 100)} · `
        + `${KIND_WORDS[p.kind] || p.kind}` }),
      h('p.st-del-summary', { 'data-testid': 'pl-sheet-ask', text: upgrade
        ? `Version ${p.version} asks for ${countText(n, true)}:`
        : 'If you allow it, it can:' }),
      permissionList(p, upgrade ? added : p.permissions, p.permissions),
      p.signed ? h('p.st-hint', { 'data-testid': 'pl-sheet-signed', text: signedLine(p) })
        : h('p.st-pl-unsigned', { 'data-testid': 'pl-sheet-unsigned', text: unsignedLine(p) }),
      h('p.st-hint', { text: 'It can’t do anything else: no other files, no other network, nothing of your library '
        + 'or settings. Disable or Remove it at any time.' }));
    oFoot.replaceChildren(
      btn('Allow and enable', async () => {
        const v = p.version;
        closeOverlay();
        // the version and the permissions this sheet worded: the host approves only those (PL4 review N1)
        await act(() => api.approve(p.id, v, p.permissions), async (r) => {
          if (!r.ok) return say(`Not enabled: ${errText(r)}.`);
          say(`${nameOf(p)} is enabled.`);
          if (restart) await api.start(p.id);
        });
      }, { class: 'st-pl-primary', 'data-testid': 'pl-sheet-enable' }),
      btn('Not now', () => {
        closeOverlay();
        say(`${nameOf(p)} stays off.`);
      }, { 'data-testid': 'pl-sheet-cancel' }));
    focusFirst();
  }

  function showPermissions(p) {
    openOverlay('permissions', p.id, `${nameOf(p)}: permissions`);
    oBody.replaceChildren(permissionList(p, p.permissions, p.permissions),
      p.signed ? null : h('p.st-pl-unsigned', { text: unsignedLine(p) }),
      // Disable keeps the approval (Enable doesn't ask again): only Remove takes it back (PL4 review N2)
      h('p.st-hint', { 'data-testid': 'pl-perm-hint',
        text: 'Disable stops it from running. To take these permissions back, remove the plugin.' }));
    oFoot.replaceChildren(btn('Close', () => closeOverlay(), { 'data-testid': 'pl-perm-close' }));
    focusFirst();
  }

  // ------------------------------------------------------------------------------------------------ settings
  async function showSettings(p) {
    openOverlay('settings', p.id, `${nameOf(p)}: settings`);
    oBody.replaceChildren(h('p.st-del-summary', { text: 'Loading…' }));
    oFoot.replaceChildren();
    let r;
    try {
      r = await api.settings(p.id);
    } catch (err) {
      r = { ok: false, error: String(err) };
    }
    if (overlayKind !== 'settings' || overlayId !== p.id) return;
    if (!r || !r.ok || !Array.isArray(r.fields)) {
      oBody.replaceChildren(h('p.st-del-summary', { text: `The settings could not be read: ${errText(r)}.` }));
      oFoot.replaceChildren(btn('Close', () => closeOverlay()));
      return;
    }
    const values = isObj(r.values) ? r.values : {};
    const secretsSet = isObj(r.secrets) ? r.secrets : {};
    const rows = r.fields.map((f) => fieldRow(f, values[f.key], secretsSet[f.key] === true));
    formRows = { id: p.id, rows };
    const err = h('p.st-pl-err', { 'data-testid': 'pl-form-error', role: 'alert' });
    oBody.replaceChildren(h('form.st-pl-form', { 'data-testid': 'pl-form', on: { submit: (e) => e.preventDefault() } },
      ...rows.map((x) => x.el)), err);
    oFoot.replaceChildren(
      btn('Save', async () => {
        const out = { values: {}, secrets: {}, unset: [] };
        let bad = false;
        for (const x of rows) {
          const v = x.read();
          x.setError(v.error || '');
          if (v.error) bad = true;
          else if (v.secret) out.secrets[x.key] = v.value;
          else if (v.unset) out.unset.push(x.key);
          else if (!v.skip) out.values[x.key] = v.value;
        }
        if (bad) return;
        const s = await api.saveSettings(p.id, out.values, out.secrets, out.unset);
        if (!s || !s.ok) {
          err.textContent = `Not saved: ${errText(s)}${s && s.key ? ` (${s.key})` : ''}.`;
          return;
        }
        for (const x of rows) x.clearSecret(); // a secret is never put back into a box
        closeOverlay();
        toast(`${nameOf(p)}: settings saved`);
        // SETFLOWTEST (the D65 gate): an enabled, approved integration that waited only for these settings starts
        // now, as Run would. Before, a first setup (Install, Allow and enable, then the host) left it Stopped until
        // the user found Run or restarted Rig
        if (p.kind === 'integration' && p.enabled && isObj(p.approved) && Array.isArray(p.missing) && p.missing.length
          && p.state !== 'running' && !p.blocked && !data.paused) {
          const now = await api.list().catch(() => null);
          const q = now && Array.isArray(now.plugins) ? now.plugins.find((x) => x.id === p.id) : null;
          if (q && q.enabled && !(Array.isArray(q.missing) && q.missing.length) && q.state !== 'running' && !q.blocked
            && !now.paused) {
            await act(() => api.start(p.id), (r) => say(r.ok ? `Starting ${nameOf(p)}…`
              : `Not started: ${errText(r)}.`));
          }
        }
        refresh();
      }, { class: 'st-pl-primary', 'data-testid': 'pl-form-save' }),
      btn('Cancel', () => closeOverlay(), { 'data-testid': 'pl-form-cancel' }));
    focusFirst();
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
    const hint = f.type === 'secret' ? 'Kept in the Keychain; never shown again.' : null;
    const el = h('div.st-row.st-pl-field', { 'data-key': key },
      h('div.st-label', {}, h('label', { for: id, text: label }), hint ? h('span.st-hint', { text: hint }) : null),
      h('div.st-control', {}, control, errEl));
    return { key, el, read, sync, clearSecret, setError: (t) => { errEl.textContent = t; } };
  }

  // ------------------------------------------------------------------------------------------------ logs
  async function showLogs(id, again = false) {
    const p = byId(id);
    if (!again) {
      openOverlay('logs', id, `${nameOf(p)}: log`);
      oFoot.replaceChildren(btn('Refresh', () => showLogs(id, true), { 'data-testid': 'pl-logs-refresh' }),
        btn('Close', () => closeOverlay(), { 'data-testid': 'pl-logs-close' }));
    }
    let r;
    try {
      r = await api.logs(id);
    } catch (err) {
      r = { error: String(err) };
    }
    if (overlayKind !== 'logs' || overlayId !== id) return;
    const lines = r && Array.isArray(r.lines) ? r.lines : [];
    oBody.replaceChildren(lines.length
      ? h('ol.st-pl-log', { 'data-testid': 'pl-log' }, ...lines.map((l) => h('li', { 'data-level':
        cleanPluginText(l.level, 8) }, h('span.st-pl-time', { text: Number.isFinite(l.at) ? clock(l.at) : '' }),
      h('span.st-pl-lvl', { text: cleanPluginText(l.level, 8) }), h('span', { text: cleanPluginText(l.text, 2048) }))))
      : h('p.st-del-summary', { 'data-testid': 'pl-log-empty', text: 'Nothing logged since Rig started.' }));
    if (!again) focusFirst();
  }

  // ------------------------------------------------------------------------------------------------ remove
  function confirmRemove(p, why = null) {
    const name = p ? nameOf(p) : cleanPluginText(why && why.id, 64);
    const id = p ? p.id : why.id;
    openOverlay('remove', id, `Remove ${name}?`);
    oBody.replaceChildren(
      h('p.st-del-summary', { text: 'Its files, its stored data and its settings (secrets too) are deleted.' }),
      h('p.st-hint', { 'data-testid': 'pl-remove-keeps', text: 'Anything it added to My Samples, My Pads or your patch '
        + 'packs stays: that is yours. Delete sounds separately in Sounds & Samples if you want them gone.' }));
    oFoot.replaceChildren(
      btn('Remove', async () => {
        closeOverlay();
        await act(() => api.remove(id), (r) => say(r.ok ? `Removed ${name}.` : `Not removed: ${errText(r)}.`));
      }, { class: 'danger st-pl-primary', 'data-testid': 'pl-remove-confirm' }),
      btn('Cancel', () => closeOverlay(), { 'data-testid': 'pl-remove-cancel' }));
    focusFirst();
  }

  // ------------------------------------------------------------------------------------------------ rows
  function row(p) {
    const st = stateOf(p);
    const err = lastErrorOf(p);
    const missing = Array.isArray(p.missing) ? p.missing.map((x) => cleanPluginText(x, 200)).filter(Boolean) : [];
    const running = ['running', 'starting', 'restarting'].includes(p.state);
    const light = isObj(p.status) && p.state === 'running'
      ? h('span.st-pl-light', { 'data-light': cleanPluginText(p.status.state, 16), 'data-testid': `pl-light-${p.id}`,
        text: cleanPluginText(p.status.text, 80) || cleanPluginText(p.status.state, 16) })
      : null;
    const b = (text, on, key, extra = {}) => btn(text, on, { 'data-testid': `pl-${key}-${p.id}`, disabled: busy,
      ...extra });
    // PLUGINS21: a withdrawn version can't run at all (PLUGFOLDER: unsigned no longer blocks)
    const blocked = typeof p.blocked === 'string' && p.blocked ? cleanPluginText(p.blocked, 200) : '';
    const upd = isObj(p.update) && typeof p.update.version === 'string' ? p.update : null;
    const enable = blocked && !p.enabled ? null : p.enabled
      ? b('Disable', () => act(() => api.setEnabled(p.id, false), (r) => say(r.ok ? `${nameOf(p)} is off.`
        : `Not disabled: ${errText(r)}.`)), 'disable')
      : b('Enable', async () => {
        // only what the user approved: anything new goes through the sheet (the host refuses it otherwise)
        if (Object.keys(addedPermissions(p.approved, p.permissions)).length || !isObj(p.approved)) return openSheet(p);
        await act(() => api.setEnabled(p.id, true), (r) => say(r.ok ? `${nameOf(p)} is enabled.`
          : `Not enabled: ${errText(r)}.`));
      }, 'enable');
    const codeKind = p.kind === 'importer' || p.kind === 'integration';
    const run = !codeKind || (blocked && !running) ? null : running
      ? b('Stop', () => act(() => api.stop(p.id), (r) => say(r.ok ? `${nameOf(p)} stopped.`
        : `Not stopped: ${errText(r)}.`)), 'stop')
      : b('Run', () => act(() => api.start(p.id), (r) => say(r.ok ? `Starting ${nameOf(p)}…`
        : `Not started: ${errText(r)}.`)), 'run', { disabled: busy || !p.enabled || missing.length > 0
        || (data.paused && p.kind === 'integration'),
      title: !p.enabled ? 'Enable it first' : missing.length ? 'Fill in its settings first'
        : data.paused && p.kind === 'integration' ? 'Plugins are paused: resume them first' : null });
    const hasFields = Array.isArray(p.settings) && p.settings.length > 0;
    return h('div.st-pl-row', { role: 'listitem', 'data-id': p.id, 'data-state': st.state,
      'data-testid': `pl-row-${p.id}` },
    h('div.st-pl-top', {},
      h('span.st-pl-name', { text: nameOf(p) }),
      h('span.st-pl-ver', { text: String(p.version || '') }),
      h('span.st-pl-kind', { text: KIND_WORDS[p.kind] || '' }),
      p.signed ? h('span.st-pl-badge.st-pl-signed', { text: 'Signed', title: signedLine(p),
        'data-testid': `pl-signed-${p.id}` })
        : h('span.st-pl-badge', { text: 'Unsigned', title: unsignedLine(p), 'data-testid': `pl-unsigned-${p.id}` }),
      h('span.st-pl-state', { 'data-tone': st.tone, 'data-testid': `pl-state-${p.id}`, text: st.text }),
      light),
    h('div.st-pl-id', { text: p.id }),
    p.description ? h('div.st-pl-desc', { text: cleanPluginText(p.description, 300) }) : null,
    // PLUGFOLDER (D66): a plugin added from a folder says so, plainly, on its row
    fromFolder(p) ? h(p.signed ? 'div.st-pl-desc' : 'div.st-pl-unsigned', { 'data-testid': `pl-folder-${p.id}`,
      text: p.signed ? FOLDER_SIGNED_LINE : FOLDER_LINE }) : null,
    err ? h('div.st-pl-error', { 'data-testid': `pl-error-${p.id}`, text: `Last error: ${err}` }) : null,
    blocked ? h('div.st-pl-error', { 'data-testid': `pl-blocked-${p.id}`, text: `Can’t run: ${blocked}.` }) : null,
    upd ? h('div.st-pl-desc', { 'data-testid': `pl-update-line-${p.id}`, text: upd.pending
      ? `Version ${cleanPluginText(upd.version, 32)} is ready: it installs at a quiet moment (never mid-song).`
      : upd.needsApproval ? `Version ${cleanPluginText(upd.version, 32)} asks for more: Update shows what.`
        : `Version ${cleanPluginText(upd.version, 32)} is available.` }) : null,
    missing.length ? h('div.st-pl-error', { 'data-testid': `pl-missing-${p.id}`,
      text: `Needs settings before it can run: ${missing.join(', ')}.` }) : null,
    netLine(p),
    exportRows(p),
    playRow(p),
    h('div.st-inline.st-pl-buttons', {},
      enable, run,
      upd && hasCatalog ? b('Update', () => install(null, { id: p.id, name: p.name, version: upd.version,
        update: true }), 'update', { class: 'st-pl-primary', title: `Install version ${upd.version}` }) : null,
      // PLUGFOLDER (D66): for everyone (was the developer's Reload)
      p.canReload && fromFolder(p) ? b('Update from folder', () => install(p.id), 'reload',
        { title: 'Copy it again from the folder it was added from' }) : null,
      hasFields ? b('Settings…', () => showSettings(p), 'settings') : null,
      b('Permissions', () => showPermissions(p), 'perms'),
      b('Log', () => showLogs(p.id), 'logs'),
      b('Remove…', () => confirmRemove(p), 'remove', { class: 'danger' })));
  }

  // ------------------------------------------------------------------------------------------------ Available
  const AVAIL = {
    install: 'Install', installed: 'Installed', update: 'Update', older: 'A newer version is installed',
    folder: 'Added from a folder',
  };
  async function loadCatalog(refresh) {
    if (!hasCatalog) return;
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
      error: r && isObj(r.error) ? r.error : r && r.ok === false ? { message: String(r.error || 'no answer') } : null,
    };
    renderAvailable();
  }

  function availRow(a) {
    const id = String(a.id || '');
    const state = ['install', 'installed', 'update', 'older', 'needs-rig', 'folder'].includes(a.state) ? a.state
      : 'install';
    const needs = state === 'needs-rig';
    const working = cat.installing.includes(id);
    const summary = Array.isArray(a.permissionsSummary) ? a.permissionsSummary.map((t) => cleanPluginText(t, 200))
      .filter(Boolean) : [];
    const canAct = state === 'install' || state === 'update';
    const label = needs ? `Needs Worship Rig ${cleanPluginText(a.minRig, 16)}` : working ? 'Installing…'
      : AVAIL[state];
    return h('div.st-pl-row.st-pl-offer', { role: 'listitem', 'data-id': id, 'data-state': state,
      'data-testid': `pl-avail-${id}`, 'aria-disabled': needs ? 'true' : null },
    h('div.st-pl-top', {},
      h('span.st-pl-name', { text: cleanPluginName(a.name) }),
      h('span.st-pl-ver', { text: cleanPluginText(a.version, 32) }),
      h('span.st-pl-kind', { text: KIND_WORDS[a.kind] || '' }),
      h('span.st-pl-badge.st-pl-signed', { text: 'Signed', title: SIGNED_LINE })),
    a.description ? h('div.st-pl-desc', { text: cleanPluginText(a.description, 300) }) : null,
    summary.length ? h('ul.st-pl-perms.st-pl-summary', {}, ...summary.map((t) => h('li', { text: t }))) : null,
    h('div.st-inline.st-pl-buttons', {},
      btn(label, () => install(null, { id, name: a.name, version: a.version, update: state === 'update' }),
        { 'data-testid': `pl-avail-btn-${id}`, disabled: busy || !canAct || working,
          class: canAct ? 'st-pl-primary' : null,
          title: needs ? `This plugin needs Worship Rig ${a.minRig} or later. Update Worship Rig first.`
            : state === 'folder' ? 'You added a plugin with this id from a folder. Remove it first to install this '
              + 'one.' : null })));
  }

  function renderAvailable() {
    if (!hasCatalog || destroyed) return;
    checkBtn.disabled = busy || cat.fetching || cat.off;
    const rows = cat.available.map(availRow);
    let line = '';
    if (cat.fetching) line = 'Reading the catalogue…';
    else if (cat.off) {
      line = 'Update checks are off (Settings › Mac › Updates), so the catalogue isn’t read. Turn them on to see and '
        + 'update plugins.';
    } else if (cat.error && cat.error.code !== 'unsupported') {
      line = `The catalogue couldn’t be read: ${cleanPluginText(cat.error.message, 200)}.`;
    }
    if (!rows.length && !cat.fetching && !cat.off) {
      rows.push(h('p.st-hint', { 'data-testid': 'pl-avail-empty', text: 'Nothing to show yet.' }));
    }
    availStatus.textContent = line;
    availList.replaceChildren(...rows);
  }

  function render() {
    if (destroyed) return;
    safe.hidden = !data.safeStart;
    devLine.hidden = !data.developer;
    installBtn.disabled = busy; // PLUGFOLDER (D66): for everyone
    pausedLine.hidden = !data.paused;
    pauseBtn.disabled = busy;
    pauseBtn.textContent = data.paused ? 'Resume plugins' : 'Pause all plugins';
    pauseBtn.setAttribute('aria-pressed', String(data.paused));
    const rows = data.plugins.map(row);
    for (const [id, why] of Object.entries(data.problems)) {
      rows.push(h('div.st-pl-row', { role: 'listitem', 'data-id': id, 'data-state': 'broken',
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
    renderAvailable();
  }

  render();
  refresh();
  loadCatalog(true); // PLUGINS21: the catalogue is read when Settings › Plugins opens (only if update checks are on)
  return {
    el,
    refresh,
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
      watch(false);
      unsub();
      unlearn();
      if (learning && learn) learn.cancel();
      window.removeEventListener('keydown', onKey);
      if (ownsFlag) document.documentElement.removeAttribute('data-gb-import');
      overlay.remove();
    },
  };
}
