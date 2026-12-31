// Settings suite, "mac" mode: Settings › Plugins (lane PL4, views/settings-plugins.js) on the settings fixture with a
// FAKE native window.rig (shell 'native', platform 'macos') standing in for the Mac app. Without rig.plugins (Swift
// didn't inject app/js/plugin-host/rig-plugins.js: the iPad, Chrome, a host before 2.1) there is no category; with it,
// a fake rig.plugins answers like RigPlugins.swift (PLUGINS21: `developer` says whether the developer switch is on;
// `catalog` / `installAvailable` answer like RigPluginCatalogHost) (states, approval, the form's view without secrets, logs, remove). What
// the host itself does (the approval check, the Keychain, the copy off the main thread, the storage fence) is tested
// in the Swift unit tests and the self-test's plugins-ui row. Called by run.mjs's mac mode; results go into its table.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { permissionLines, FOLDER_LINE } from '../../../app/js/shared/plugin-sheet.js';

/** What the fake list starts with: one plugin in each state the row shows, and one folder that failed to load. */
const base = (id, extra = {}) => ({ id, name: id.split('.').pop(), version: '1.0.0', kind: 'integration',
  author: 'Test', description: '', license: 'MIT', signed: false, reserved: false, enabled: true, state: 'stopped',
  reason: null, permissions: { notify: true }, settings: [], approved: { notify: true }, canReload: true,
  crashStopped: false, missing: [], status: null, logs: 0, fromFolder: true, origin: 'folder', ...extra });
export const FAKE_PLUGINS = [
  base('org.example.running', { name: 'Running One', state: 'running', status: { state: 'ok', text: 'Connected' } }),
  base('org.example.stopped', { name: 'Stopped One' }),
  base('org.example.disabled', { name: 'Disabled One', enabled: false }),
  base('org.example.suspended', { name: 'Suspended One', state: 'suspended',
    reason: '100 rate-limited messages in a minute' }),
  base('org.example.crashed', { name: 'Crashed One', crashStopped: true,
    reason: 'stopped after 3 failures in 10 minutes: the web content process ended' }),
  base('org.example.secret', { name: 'Secret One', enabled: true, approved: {}, permissions: {},
    settings: [{ key: 'token', type: 'secret', label: 'API token', required: true },
      { key: 'n', type: 'number', label: 'Count', min: 0, max: 10, default: 3 },
      { key: 'mode', type: 'choice', label: 'Mode', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
        default: 'a' },
      { key: 'mixer', type: 'lan-host', label: 'Mixer' }] }),
];
const STORED_SECRET = 'hunter22-STORED-SECRET';
/** A first install asking for a little of everything (an importer), and its upgrade asking for one thing more. */
const NEW_PERMS = {
  read: [{ pick: 'folder', label: 'Your library folder', types: ['.exs', '.wav'] }],
  write: ['samples'], convert: true, quotaGB: 40, notify: true,
  panel: true, // PANELS (2.2): a sidebar tab, its own line on the sheet
};

function installFakeNative(o) {
  const subs = new Set();
  const F = {
    calls: [],
    list: o.plugins ? JSON.parse(JSON.stringify(o.plugins)) : null,
    problems: o.problems || {},
    safeStart: !!o.safeStart,
    developer: o.developer !== false,
    catalog: o.catalog ? JSON.parse(JSON.stringify(o.catalog)) : null,
    catalogOff: false,
    secrets: {},
    values: {},
    next: null, // the next install's plugin entry (or {error}/{cancelled})
    change() {
      for (const cb of subs) cb();
    },
  };
  window.__pl = F;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const find = (id) => F.list.find((p) => p.id === id);
  const later = (v, ms = 20) => new Promise((r) => setTimeout(() => r(clone(v)), ms));
  window.rig = { isElectron: false, shell: 'native', platform: 'macos', onMenu: () => () => {} };
  if (!F.list) return; // the developer switch off: no rig.plugins (RigHost injects rig-plugins.js only when on)
  F.secrets['org.example.secret'] = { token: 'hunter22-STORED-SECRET' };
  const covered = (p) => p.approved && JSON.stringify(p.approved) === JSON.stringify(p.permissions);
  const bars = new Set();
  const getPack = (id, base = 0) => {
    const k = find(id).soundPack;
    window.__plPack(id, { state: 'getting', wanted: true, why: null, got: base, total: base + k.size });
    return { ok: true };
  };
  window.__plPack = (id, v) => {
    Object.assign(find(id).soundPack, v);
    const k = find(id).soundPack;
    for (const cb of bars) cb({ id, got: k.got, total: k.total, over: k.state !== 'getting' });
    F.change();
  };
  window.__plBar = (p) => { for (const cb of bars) cb(p); };
  window.rig.plugins = {
    list: () => {
      F.calls.push(['list']);
      return later({ plugins: F.list, problems: F.problems, safeStart: F.safeStart, api: '1.0', paused: !!F.paused,
        developer: F.developer });
    },
    install: async () => {
      F.calls.push(['install']);
      const n = F.next;
      if (!n || n.cancelled) return { ok: false, cancelled: true };
      if (n.error) return { ok: false, error: n.error, code: 'invalid' };
      // RigPlugins: a running copy is stopped, the new one lands disabled (S1); `approved` is kept
      const old = find(n.id);
      // PLUGFOLDER: added from a folder (RigPlugins.list `fromFolder`, Update from folder knows the folder)
      const entry = { fromFolder: true, origin: 'folder', canReload: true, ...n, enabled: false, state: 'stopped',
        approved: old ? old.approved : null };
      F.list = F.list.filter((p) => p.id !== n.id).concat([entry]);
      return later({ ok: true, id: n.id, version: n.version }, 80);
    },
    reload: async (id) => {
      F.calls.push(['reload', id]);
      const old = find(id);
      Object.assign(old, { enabled: false, state: 'stopped', version: F.next ? F.next.version : old.version,
        permissions: F.next ? F.next.permissions : old.permissions });
      return later({ ok: true, id, version: old.version });
    },
    // PLUGAUTO: RigPluginCatalogHost.setAutoUpdate
    setAutoUpdate: async (id, on) => {
      F.calls.push(['setAutoUpdate', id, on]);
      const p = find(id);
      if (typeof p.autoUpdate !== 'boolean') return { ok: false, error: 'it can’t update by itself' };
      p.autoUpdate = on;
      return { ok: true };
    },
    // PLUGSOUNDS (D96): RigPluginPacks, as far as the page sees it: the test moves the download on (window.__plPack)
    onProgress: (cb) => {
      bars.add(cb);
      return () => bars.delete(cb);
    },
    getSounds: async (id) => {
      F.calls.push(['getSounds', id]);
      return getPack(id);
    },
    replaceSounds: async (id) => {
      F.calls.push(['replaceSounds', id]);
      return getPack(id);
    },
    cancelDownload: async (id) => {
      F.calls.push(['cancelDownload', id]);
      if (find(id).soundPack) window.__plPack(id, { state: 'missing', wanted: false });
      return { ok: true };
    },
    soundIds: async () => later({ ok: true, ids: ['bell', 'gong'], known: F.packKnown !== false, name: 'Test sounds' }),
    approve: async (id, version, permissions, sounds) => {
      F.calls.push(['approve', id, version, ...(sounds === undefined ? [] : [sounds])]);
      if (sounds === true && find(id).soundPack.state !== 'ready') setTimeout(() => getPack(id, find(id).base || 0), 30);
      if (sounds === false) find(id).soundPack.wanted = false;
      F.approvedShown = clone(permissions ?? null);
      const p = find(id);
      if (p.version !== version) return { ok: false, error: 'another version' };
      // RigPlugins.approve (PL4 review N1): only the permissions the sheet showed
      if (JSON.stringify(permissions) !== JSON.stringify(p.permissions)) {
        return { ok: false, error: 'other permissions' };
      }
      p.approved = clone(p.permissions);
      p.enabled = true;
      return { ok: true };
    },
    setEnabled: async (id, on) => {
      F.calls.push(['setEnabled', id, on]);
      const p = find(id);
      if (on && (!covered(p) || F.refuseEnable)) return { ok: false, error: 'needs approval' };
      p.enabled = on;
      if (!on && p.state === 'running') p.state = 'stopped';
      return { ok: true };
    },
    start: async (id) => {
      F.calls.push(['start', id]);
      const p = find(id);
      if (!p.enabled) return { ok: false, error: 'not enabled' };
      if (F.paused && p.kind === 'integration') return { ok: false, error: 'Pause all plugins is on' };
      p.state = 'running';
      p.crashStopped = false;
      return { ok: true };
    },
    stop: async (id) => {
      F.calls.push(['stop', id]);
      find(id).state = 'stopped';
      return { ok: true };
    },
    remove: async (id, sounds) => {
      F.calls.push(['remove', id, ...(sounds ? [true] : [])]);
      F.list = F.list.filter((p) => p.id !== id);
      delete F.problems[id];
      return later({ ok: true });
    },
    // RigPluginForm.view: values without secrets, and which secrets are set
    settings: async (id) => {
      F.calls.push(['settings', id]);
      const p = find(id);
      const secretKeys = p.settings.filter((f) => f.type === 'secret').map((f) => f.key);
      const values = {};
      for (const f of p.settings) {
        // F.leak: a host that wrongly sends a secret's value (the page must still never show it)
        if (f.type === 'secret') {
          if (F.leak && (F.secrets[id] || {})[f.key]) values[f.key] = F.secrets[id][f.key];
          continue;
        }
        const v = (F.values[id] || {})[f.key];
        if (v !== undefined) values[f.key] = v;
        else if (f.default !== undefined) values[f.key] = f.default;
      }
      const secrets = Object.fromEntries(secretKeys.map((k) => [k, !!(F.secrets[id] || {})[k]]));
      return later({ ok: true, fields: p.settings, values, secrets, version: 1 });
    },
    saveSettings: async (id, values, secrets, unset) => {
      F.calls.push(['saveSettings', id, clone(values), Object.fromEntries(Object.entries(secrets)
        .map(([k, v]) => [k, v === null ? null : `<${String(v).length} chars>`]))]);
      F.lastUnset = clone(unset ?? null);
      F.lastSecret = Object.values(secrets).find((v) => typeof v === 'string') || F.lastSecret;
      F.values[id] = { ...(F.values[id] || {}), ...values };
      for (const [k, v] of Object.entries(secrets)) {
        F.secrets[id] ||= {};
        if (v === null) delete F.secrets[id][k];
        else F.secrets[id][k] = v;
      }
      const p = find(id);
      p.missing = p.settings.filter((f) => f.required && f.type === 'secret' && !(F.secrets[id] || {})[f.key])
        .map((f) => f.label);
      return { ok: true };
    },
    logs: async (id) => {
      F.calls.push(['logs', id]);
      return later({ lines: id === 'org.example.running'
        ? [{ at: Date.UTC(2026, 11, 3, 10, 0, 0), level: 'info', text: 'connected to ‮evil‬\nline two' },
          { at: Date.UTC(2026, 11, 3, 10, 0, 1), level: 'error', text: 'token •••' }]
        : [] });
    },
    onChange: (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    // lane PL7: RigPlugins.pauseAll (running integrations stop) and RigPluginIntegrations.invoke
    pauseAll: async (on) => {
      F.calls.push(['pauseAll', on]);
      F.paused = on;
      if (on) for (const p of F.list) if (p.kind === 'integration' && p.state === 'running') p.state = 'stopped';
      return { ok: true, paused: on };
    },
    invoke: async (id, name) => {
      F.calls.push(['invoke', id, name]);
      return { ok: true };
    },
    // PLAYNOTES: RigPluginPlay.setUnder (Rig keeps "Keep playing quietly while I play"; RigPlugins.list playUnder)
    // SOUNDS: RigPluginSounds (F.sounds: a plugin's list; F.pick: what "the user picks" does)
    sounds: async (id) => later({ ok: true, sounds: (F.sounds || {})[id] || [], used: 24e6, quota: 1073741824,
      folder: F.folder === undefined ? undefined : F.folder }),
    soundFolder: async (id, action) => {
      F.calls.push(['soundFolder', id, action]);
      F.folder = action === 'leave' ? null : F.nextFolder || F.folder;
      F.change();
      return later({ ok: true });
    },
    addSounds: async (id) => {
      F.calls.push(['addSounds', id]);
      if (!F.pick) return later({ ok: false, cancelled: true });
      F.sounds[id].push(...F.pick.add);
      return later({ ok: true, added: F.pick.add.map((s) => s.id), failed: F.pick.failed });
    },
    removeSound: async (id, sound) => {
      F.calls.push(['removeSound', id, sound]);
      F.sounds[id] = F.sounds[id].filter((s) => s.id !== sound);
      return later({ ok: true });
    },
    setPlayUnder: async (id, on) => {
      F.calls.push(['setPlayUnder', id, on]);
      const p = F.list.find((x) => x.id === id);
      if (p) p.playUnder = on;
      return { ok: true };
    },
    // WINDOW: RigPluginWindows (a running plugin's own window)
    openWindow: async (id) => {
      F.calls.push(['openWindow', id]);
      return F.windowError ? { ok: false, error: F.windowError } : { ok: true };
    },
    // pl7-skeptic S1: the export controls the host lists (RigPlugins.liveExports)
    hasExport: (c) => (F.live || []).includes(c),
    watch: async (on, who) => {
      F.calls.push(['watch', on, ...(who ? [who] : [])]);
      F.watching = on;
      return { ok: true };
    },
  };
  if (!F.catalog) return;
  // PLUGINS21: RigPluginCatalogHost.view / install (Swift downloads and checks; the plugin lands disabled, signed)
  window.rig.plugins.catalog = async (refresh) => {
    F.calls.push(['catalog', refresh]);
    const packs = (F.catalog.packs || []).map((p) => ({ ...p, state: find(p.id) ? 'installed' : 'install' })); // PACKS (D100)
    return later(F.catalogOff ? { ok: true, off: true, available: F.catalog.available, packs, installing: [] }
      : { ok: true, off: false, available: F.catalog.available, packs, installing: [], seq: 4 });
  };
  window.rig.plugins.installAvailable = async (id) => {
    F.calls.push(['installAvailable', id]);
    const box = (F.catalog.packs || []).find((x) => x.id === id);
    if (box) { // PACKS: RigPluginCatalogHost.install: Get was the yes, its sounds are on their way
      F.list = F.list.filter((p) => p.id !== id).concat([{ id, name: box.name, version: box.version, kind: 'content', author: 'A. Pianist',
        license: 'CC-BY-4.0', description: box.description, signed: true, enabled: true, state: 'stopped', approved: {}, permissions: {},
        settings: [], missing: [], soundPack: { name: box.id, version: '1.0.0', size: box.size, bytes: box.size, state: 'missing', wanted: true,
          can: true, got: 0, total: 0, why: null } }]);
      getPack(id, 2000);
      return later({ ok: true, id, version: box.version }, 30);
    }
    const a = F.catalog.available.find((x) => x.id === id);
    if (!a || !['install', 'update'].includes(a.state)) return { ok: false, error: 'refused', code: 'installed' };
    const old = find(id);
    const entry = { id, name: a.name, version: a.version, kind: a.kind, author: 'Worship Rig', description: '',
      license: 'MIT', signed: true, keyId: 'rig-2026-a', reserved: false, enabled: false, state: 'stopped',
      reason: null, permissions: F.catalog.permissions[id] || { notify: true }, settings: [],
      approved: old ? old.approved : null, canReload: false, crashStopped: false, missing: [], status: null, logs: 0,
      blocked: null, update: null, origin: 'catalogue', autoUpdate: true, base: a.size,
      soundPack: a.soundPack ? { ...a.soundPack, bytes: a.soundPack.size + 6e6, state: 'missing', wanted: null, can: true, got: 0,
        total: 0, why: null } : null };
    F.list = F.list.filter((p) => p.id !== id).concat([entry]);
    a.state = 'installed';
    return later({ ok: true, id, version: a.version }, 80);
  };
}

/** PLUGINS21: what a user without the developer switch has: a signed catalogue plugin with an update, and
 *  (PLUGFOLDER, D66) an unsigned one added from a folder, which is not blocked: it runs once allowed. */
const EVERYONE = [
  base('org.example.signedone', { name: 'Signed One', signed: true, keyId: 'rig-2026-a', canReload: false,
    fromFolder: false, origin: 'catalogue', update: { version: '1.1.0', pending: false, needsApproval: false },
    autoUpdate: true, updatesFrom: 'catalogue', lastUpdate: { version: '1.0.0', at: Date.UTC(2026, 11, 20, 12) } }),
  base('org.example.devone', { name: 'Dev One', enabled: false, canReload: true, blocked: null, autoUpdate: false,
    updatesFrom: 'folder' }),
];
const offer = (id, extra) => ({ id, name: id.split('.').pop(), version: '1.0.0', minRig: '2.0.0',
  kind: 'integration', description: 'Does a thing', size: 1000, permissionsSummary: ['Show short messages'],
  state: 'install', ...extra });
const CATALOG = {
  available: [
    offer('org.example.avail', { name: 'Avail' }),
    offer('com.ryanmye.setflow', { name: 'SetFlow', minRig: '2.1.0', state: 'needs-rig' }),
    offer('org.example.signedone', { name: 'Signed One', version: '1.1.0', state: 'update', installed: '1.0.0' }),
    // PLUGFOLDER: the catalogue lists an id the user added from a folder: never Install / Update over it
    offer('org.example.devone', { name: 'Dev One', version: '2.0.0', state: 'folder', installed: '1.0.0' }),
  ],
  permissions: { 'org.example.avail': { notify: true, read: ['song'] } },
};

/** The fixture has no themes of its own: the Day one, as main.js puts it on (or back to Classic). */
const themeOf = (o, light) => o.ev(async (v) => {
  const { themeAttrs, byId } = await import('/app/js/shared/themes.js');
  const t = byId(v ? 'daylight-day' : 'classic');
  document.getElementById('test-theme')?.remove();
  if (t.css) {
    const l = Object.assign(document.createElement('link'), { id: 'test-theme', rel: 'stylesheet', href: `/app${t.css}` });
    await new Promise((r) => { l.onload = r; l.onerror = r; document.head.append(l); });
  }
  const at = themeAttrs(t.id);
  for (const [e, x] of [[document.documentElement, at.html], [document.body, at.body]]) {
    delete e.dataset.theme;
    delete e.dataset.mode;
    Object.assign(e.dataset, x || {});
  }
}, light);

/**
 * @param {{browser: import('playwright').Browser, createServer: Function, ROOT: string, SHOTS: string,
 *   results: object[]}} o
 */
export async function runPlugins({ browser, createServer, ROOT, SHOTS, results }) {
  const mode = 'mac';
  const userSamplesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-settings-plugins-'));
  const server = createServer({ appDir: ROOT, port: 0, userSamples: [userSamplesDir] });
  const info = await server.listen();
  const origin = `http://127.0.0.1:${info.port}`;
  const fixture = `${origin}/test/phase2/settings/fixture.html?key=rig.v1`;
  const errors = [];
  const T = async (name, fn) => {
    if (process.env.RIG_ONLY && !new RegExp(process.env.RIG_ONLY).test(name)) return;
    const t0 = Date.now();
    try {
      await fn();
      results.push({ mode, name, ok: true });
      console.log(`  ✓ [${mode}] ${name} (${Date.now() - t0} ms)`);
    } catch (err) {
      results.push({ mode, name, ok: false, err });
      const stack = String(err && err.stack ? err.stack : err).split('\n').slice(0, 6).join('\n      ');
      console.log(`  ✗ [${mode}] ${name}\n      ${stack}`);
    }
  };
  /** A fresh context and page with the fake native rig (`o.plugins` null: the developer switch off). */
  const open = async (o) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await pinTheme(context, 'classic');
    await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
    await context.addInitScript(installFakeNative, o);
    const page = await context.newPage();
    // the themes' own faces, which the fixture's page is not beside
    await page.route('**/fonts/*.woff2', (r) => r.fulfill({ path: path.join(ROOT, 'app/fonts', path.basename(new URL(r.request().url()).pathname)) }));
    const requests = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${m.text()} @ ${m.location()?.url || '?'}`));
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e.stack || e.message).split('\n').slice(0, 4).join(' | ')}`));
    await page.goto(fixture);
    await page.waitForFunction(() => !!(window.__rig && window.__rig.views && window.__rig.views.settings), null,
      { timeout: 20000 });
    await waitRigReady(page, { timeout: 30000, what: `[${mode}] window.__rig.ready` });
    const ev = (fn, arg) => page.evaluate(fn, arg);
    const until = (fn, arg, timeout = 10000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
    const show = async (section = 'plugins') => {
      await ev((s) => window.__rig.ctx.openSettings({ section: s }), section);
      await until(() => window.__rig.views.settings.isOpen);
    };
    const calls = (name) => ev((n) => window.__pl.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
    // SETTINGS2: a plugin's own page (Settings › Plugins › <name>), and back to the list
    const plPage = async (id) => {
      await page.click(`[data-testid="pl-open-${id}"]`);
      await until((i) => document.querySelector('[data-testid="settings-subpage-plugins"]')?.dataset.sub === i
        && !!document.querySelector(`[data-testid="pl-page-state-${i}"]`), id);
    };
    const back = async () => {
      await page.click('[data-testid="settings-subpage-back"]');
      await until(() => !document.querySelector('[data-testid="settings-subpage-plugins"]'));
    };
    return { context, page, requests, ev, until, show, calls, plPage, back };
  };

  console.log(`\n[${mode}] ${origin} (fake native window.rig: Settings › Plugins)`);
  try {
    await T('Plugins, no rig.plugins (iPad, Chrome, an older host): no category, no DOM, no request, no call',
      async () => {
      const { context, page, requests, ev, until, show } = await open({ plugins: null });
      try {
        await show('about');
        const r = await ev(() => ({
          tabs: [...document.querySelectorAll('#view-settings [role=tab]')].map((t) => t.dataset.cat),
          dom: !!document.querySelector('[data-cat="plugins"], [data-testid="settings-plugins"], .st-plugins, '
            + '[data-testid="pl-overlay"]'),
          api: typeof window.rig.plugins,
        }));
        assert.ok(!r.tabs.includes('plugins'), `tabs: ${r.tabs}`);
        assert.equal(r.dom, false);
        assert.equal(r.api, 'undefined');
        // pl7-skeptic R2-4: a stale plugin mapping is listed in the Learn table with Remove, and no Learn
        const pid = 'plugin:org.example.gone:next';
        await ev((i) => window.__rig.store.setMidiLearn(i, { note: 70, channel: 0 }), pid);
        await show('midi');
        await until((i) => !!document.querySelector(`tr[data-control="${i}"]`), pid);
        const row = await ev((i) => [...document.querySelectorAll(`tr[data-control="${i}"] button`)]
          .map((b) => b.textContent), pid);
        assert.deepEqual(row, ['Remove'], `the stale row's buttons: ${row}`);
        await ev((i) => document.querySelector(`tr[data-control="${i}"] .st-remove`).click(), pid);
        await until((i) => !(window.__rig.store.get().settings.midiLearn || {})[i], pid);
        // a deep link to it lands on a category that exists, and still loads nothing
        await ev(() => window.__rig.ctx.openSettings({ section: 'plugins' }));
        await until(() => window.__rig.views.settings.isOpen && window.__rig.views.settings.category !== 'plugins');
        await page.waitForTimeout(300);
        const plugin = requests.filter((u) => /plugin/.test(u));
        assert.deepEqual(plugin, [], 'no plugin module requested');
      } finally {
        await context.close();
      }
    });

    await T('Plugins for everyone (2.1, switch off): Installed, Add from a folder, Available; signed install',
      async () => {
        const off = await open({ plugins: EVERYONE, developer: false, catalog: CATALOG });
        const q = (sel) => off.page.$(sel);
        try {
          await off.show('about');
          const tabs = await off.ev(() => [...document.querySelectorAll('#view-settings [role=tab]')]
            .map((t) => t.dataset.cat));
          assert.ok(tabs.includes('plugins'), `the Plugins category for everyone: ${tabs}`);
          await off.page.click('[data-testid="settings-tab-plugins"]');
          await off.until(() => !!document.querySelector('[data-testid="pl-avail-org.example.avail"]'));
          // Installed and Available are both there
          assert.equal(await off.page.isVisible('[data-testid="pl-installed-h"]'), true);
          assert.equal(await off.page.isVisible('[data-testid="pl-avail-section"]'), true);
          assert.deepEqual(await off.calls('catalog'), [[true]], 'the catalogue is read (refresh) when it opens');
          // PLUGFOLDER (D66): Add a plugin from a folder for everyone, with its warning; Update from folder only on
          // the plugin that came from a folder; the developer line is not there
          assert.equal(await off.page.isVisible('[data-testid="pl-folder-section"]'), true, 'the folder section');
          assert.equal(await off.page.isVisible('[data-testid="pl-install"]'), true, 'Choose folder… for everyone');
          assert.equal(await off.page.textContent('[data-testid="pl-install"]'), 'Choose folder…');
          assert.match(await off.page.textContent('[data-testid="pl-folder-section"]'),
            /^Add a plugin from a folder.*manifest\.json inside/);
          assert.equal(await off.page.textContent('[data-testid="pl-folder-warning"]'),
            'Plugins from a folder aren’t checked by Worship Rig. Only add plugins you trust.');
          assert.equal(await off.page.isHidden('[data-testid="pl-developer"]'), true);
          assert.match(await off.page.textContent('[data-testid="pl-intro"]'), /own sandbox/);
          assert.doesNotMatch(await off.page.innerText('[data-testid="settings-plugins"]'), /developer switch is on/);
          // badges: Signed / From a folder (SETTINGS2: the unsigned badge says where it came from); the list row has
          // the on/off switch, its page the rest
          assert.equal(await off.page.textContent('[data-testid="pl-signed-org.example.signedone"]'), 'Signed');
          assert.equal(await off.page.textContent('[data-testid="pl-unsigned-org.example.devone"]'), 'From a folder');
          assert.equal(await off.page.getAttribute('[data-testid="pl-switch-org.example.devone"]', 'aria-pressed'),
            'false');
          assert.equal(await off.page.textContent('[data-testid="pl-line-org.example.signedone"]'),
            'Version 1.1.0 is available.', 'the list line says an update is there');
          assert.equal(await off.page.isVisible('[data-testid="pl-pause"]'), true, 'Pause all for everyone');
          // the folder plugin's page says where it came from, plainly, and can be enabled (PLUGFOLDER: no
          // "developer switch" block); Update from folder only there
          await off.plPage('org.example.devone');
          assert.equal(await off.page.textContent('[data-testid="settings-subpage-title"]'), 'Dev One');
          assert.equal(await off.page.textContent('[data-testid="pl-folder-org.example.devone"]'), FOLDER_LINE);
          assert.equal(await q('[data-testid="pl-blocked-org.example.devone"]'), null, 'not blocked');
          assert.ok(await q('[data-testid="pl-enable-org.example.devone"]'), 'Enable');
          assert.ok(await q('[data-testid="pl-run-org.example.devone"]'), 'Run (greyed until enabled)');
          assert.ok(await q('[data-testid="pl-remove-org.example.devone"]'), 'Remove stays');
          assert.equal(await off.page.textContent('[data-testid="pl-reload-org.example.devone"]'),
            'Update from folder');
          await off.page.locator('[data-testid="settings-panel-plugins"]').screenshot({
            path: path.join(SHOTS, 'mac-plugins-page-folder.png') });
          await off.back();
          // the catalogue plugin's page: Signed (from the catalogue), Update, no Update from folder
          await off.plPage('org.example.signedone');
          assert.equal(await q('[data-testid="pl-folder-org.example.signedone"]'), null, 'not on a catalogue plugin');
          assert.equal(await q('[data-testid="pl-reload-org.example.signedone"]'), null, 'a catalogue plugin: no '
            + 'Update from folder');
          assert.equal(await off.page.textContent('[data-testid="pl-update-org.example.signedone"]'), 'Update');
          assert.equal(await off.page.textContent('[data-testid="pl-update-line-org.example.signedone"]'),
            'Version 1.1.0 is available.');
          await off.back();
          // Available: Install; a newer Rig needed is greyed out; the update entry says Update
          const st = (id) => off.page.getAttribute(`[data-testid="pl-avail-${id}"]`, 'data-state');
          assert.equal(await st('org.example.avail'), 'install');
          assert.equal(await st('com.ryanmye.setflow'), 'needs-rig');
          assert.equal(await off.page.isDisabled('[data-testid="pl-avail-btn-com.ryanmye.setflow"]'), true);
          assert.equal(await off.page.textContent('[data-testid="pl-avail-btn-com.ryanmye.setflow"]'),
            'Needs Worship Rig 2.1.0');
          assert.equal(await off.page.getAttribute('[data-testid="pl-avail-com.ryanmye.setflow"]', 'aria-disabled'),
            'true');
          assert.equal(await off.page.textContent('[data-testid="pl-avail-btn-org.example.signedone"]'), 'Update');
          assert.match(await off.page.textContent('[data-testid="pl-avail-org.example.avail"]'), /Show short messages/);
          // PLUGFOLDER: an id added from a folder is never installed over from the catalogue
          assert.equal(await st('org.example.devone'), 'folder');
          assert.equal(await off.page.textContent('[data-testid="pl-avail-btn-org.example.devone"]'),
            'Added from a folder');
          assert.equal(await off.page.isDisabled('[data-testid="pl-avail-btn-org.example.devone"]'), true);
          await off.page.locator('[data-testid="settings-panel-plugins"]').screenshot({
            path: path.join(SHOTS, 'mac-plugins-everyone.png') });
          // Install: Swift downloads and checks it; it lands disabled and the sheet opens, signed (no unsigned line)
          await off.page.click('[data-testid="pl-avail-btn-org.example.avail"]');
          await off.until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
          assert.deepEqual(await off.calls('installAvailable'), [['org.example.avail']]);
          assert.ok(await q('[data-testid="pl-sheet-signed"]'), 'the sheet says it is signed');
          assert.equal(await q('[data-testid="pl-sheet-unsigned"]'), null);
          const lines = await off.page.$$eval('[data-testid="pl-perms"] li', (l) => l.map((x) => x.textContent));
          assert.deepEqual(lines, permissionLines({ notify: true, read: ['song'] }, 'integration').map((l) => l.text));
          assert.deepEqual(await off.calls('approve'), [], 'nothing approved before Allow');
          await off.page.click('[data-testid="pl-sheet-enable"]');
          await off.until(() => document.querySelector('[data-testid="pl-row-org.example.avail"]')?.dataset.state
            === 'running'); // REAL22: allowing an integration starts it
          assert.deepEqual(await off.calls('approve'), [['org.example.avail', '1.0.0']]);
          await off.until(() => document.querySelector('[data-testid="pl-avail-org.example.avail"]')?.dataset.state
            === 'installed');
          // PLUGFOLDER: Choose folder… without the switch: it lands off, and the sheet says it isn't checked
          await off.ev(() => {
            window.__pl.next = { ...window.__pl.list[1], id: 'org.example.fromfolder', name: 'From Folder',
              version: '1.0.0', permissions: { notify: true }, approved: null, signed: false };
          });
          await off.page.click('[data-testid="pl-install"]');
          await off.until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
          assert.deepEqual(await off.calls('install'), [[]], 'the native folder panel was asked for');
          assert.equal(await off.page.textContent('[data-testid="pl-sheet-unsigned"]'), FOLDER_LINE);
          assert.equal(await q('[data-testid="pl-sheet-signed"]'), null);
          assert.equal(await off.page.getAttribute('[data-testid="pl-row-org.example.fromfolder"]', 'data-state'),
            'disabled', 'it lands off');
          assert.match(await off.page.textContent('[data-testid="pl-status"]'),
            /^Added From Folder 1\.0\.0\. It stays off until you allow it\.$/);
          await off.page.click('[data-testid="pl-sheet-enable"]');
          await off.until(() => document.querySelector('[data-testid="pl-row-org.example.fromfolder"]')?.dataset.state
            === 'running'); // REAL22: allowing an integration starts it
          assert.deepEqual((await off.calls('approve')).at(-1), ['org.example.fromfolder', '1.0.0']);
          // Update from folder, for everyone (on its page)
          await off.plPage('org.example.fromfolder');
          await off.page.click('[data-testid="pl-reload-org.example.fromfolder"]');
          await off.until(() => /Updated From Folder/.test(document.querySelector('[data-testid="pl-status"]')
            ?.textContent || ''));
          assert.deepEqual(await off.calls('reload'), [['org.example.fromfolder']]);
          await off.back();
          // update checks off: no catalogue request answer, and the section says how to turn it on
          await off.ev(() => { window.__pl.catalogOff = true; });
          await off.page.click('[data-testid="settings-tab-about"]');
          await off.page.click('[data-testid="settings-tab-plugins"]');
          await off.until(() => /Update checks are off/.test(document.querySelector('[data-testid="pl-avail-status"]')
            ?.textContent || ''));
          assert.equal(await off.page.isDisabled('[data-testid="pl-avail-check"]'), true);
        } finally {
          await off.context.close();
        }
      });

    await T('Plugins, Update automatically (D80): on for a signed one, off for one from a folder, what it means, the '
      + 'last update', async () => {
      const o = await open({ plugins: EVERYONE, developer: false, catalog: CATALOG });
      const text = (t) => o.page.textContent(`[data-testid="${t}"]`);
      const gone = async (t) => assert.equal(await o.page.$(`[data-testid="${t}"]`), null, t);
      const pressed = (id) => o.page.getAttribute(`[data-testid="pl-auto-${id}"]`, 'aria-pressed');
      const set = (id, x) => o.ev(([i, v]) => {
        Object.assign(window.__pl.list.find((p) => p.id === i), v);
        window.__pl.change();
      }, [id, x]);
      const line = (t, re) => o.until(([i, s]) => new RegExp(s).test(document.querySelector(`[data-testid="${i}"]`)
        ?.textContent || ''), [t, re]);
      try {
        await o.show();
        await o.until(() => !!document.querySelector('[data-testid="pl-row-org.example.signedone"]'));
        const s = 'org.example.signedone';
        await o.plPage(s);
        assert.equal(await pressed(s), 'true');
        assert.equal(await text(`pl-auto-hint-${s}`), 'New versions are installed by themselves when nothing is playing. One that asks '
          + 'for more waits for you.');
        assert.equal(await text(`pl-updated-${s}`), 'Updated to 1.0.0 on 20 December 2026.');
        await o.page.locator('[data-testid="pl-sec-manage"]').screenshot({ path: path.join(SHOTS, 'mac-plugins-auto.png') });
        await o.page.click(`[data-testid="pl-auto-${s}"]`);
        await line(`pl-auto-hint-${s}`, '^New versions wait for you to press Update\\.$');
        assert.equal(await pressed(s), 'false');
        assert.ok(await o.page.$(`[data-testid="pl-update-${s}"]`), 'off: Update is still offered');
        assert.equal(await text('pl-page-status'), 'Signed One no longer updates by itself.');
        assert.equal(await o.ev(() => document.activeElement.dataset.testid), `pl-auto-${s}`, 'the focus stays');
        await o.back();
        // from a folder, unsigned: off, and it says what on means
        const d = 'org.example.devone';
        await o.plPage(d);
        assert.equal(await pressed(d), 'false');
        assert.equal(await text(`pl-auto-hint-${d}`),
          'When on, Worship Rig installs and runs any newer version put into its folder. Nobody checks it.');
        await gone(`pl-updated-${d}`);
        await o.page.click(`[data-testid="pl-auto-${d}"]`);
        await o.until((i) => document.querySelector(`[data-testid="pl-auto-${i}"]`)?.getAttribute('aria-pressed')
          === 'true', d);
        assert.deepEqual(await o.calls('setAutoUpdate'), [[s, false], [d, true]]);
        // one that waits: its folder is the way, never the catalogue's Update
        await set(d, { update: { version: '1.1.0', pending: false, needsApproval: true, folder: true } });
        await line(`pl-update-line-${d}`, '^Version 1\\.1\\.0 asks for more: Update from folder shows what\\.$');
        await gone(`pl-update-${d}`);
        assert.ok(await o.page.$(`[data-testid="pl-reload-${d}"]`), 'Update from folder');
        // signed, and being worked on in its folder: no switch, and why
        await set(d, { signed: true, autoUpdate: null, updatesFrom: null, folderChanged: true, update: null });
        await line(`pl-auto-changed-${d}`, '^Its folder has changed since you added it');
        await gone(`pl-auto-${d}`);
        // update checks off: a switch that is on says so
        await o.ev(() => { window.__pl.catalogOff = true; });
        await set(s, { autoUpdate: true });
        await o.back();
        await o.page.click('[data-testid="settings-tab-about"]');
        await o.page.click('[data-testid="settings-tab-plugins"]');
        await o.until(() => /Update checks are off/.test(document.querySelector('[data-testid="pl-avail-status"]')
          ?.textContent || ''));
        await o.plPage(s);
        assert.match(await text(`pl-auto-hint-${s}`), /^Update checks are off/);
      } finally {
        await o.context.close();
      }
    });

    await T('Plugins: the sheet opens after an Update though pushes overlap with every list, which still follows', async () => {
      const id = 'org.example.signedone';
      const o = await open({ plugins: EVERYONE, developer: false, catalog: { ...CATALOG,
        permissions: { [id]: { notify: true, read: ['song'] } } } });
      // Swift's pushes from the moment the plugin is in (its sounds' progress): one during each list, and they go on
      const churn = (name) => o.ev((n) => {
        const was = window.rig.plugins[n];
        window.rig.plugins[n] = async (...a) => {
          const r = await was(...a);
          const t = setInterval(() => window.__pl.change(), 8);
          setTimeout(() => clearInterval(t), 1500);
          return r;
        };
      }, name);
      try {
        await o.show();
        await o.until((i) => document.querySelector(`[data-testid="pl-avail-btn-${i}"]`)?.textContent === 'Update', id);
        await churn('installAvailable');
        await o.page.click(`[data-testid="pl-avail-btn-${id}"]`);
        await o.until(() => !!document.querySelector('[data-testid="pl-sheet-enable"]'), null, 4000);
        assert.match(await o.page.textContent('[data-testid="pl-perms"]'), /See the current song/);
        assert.match(await o.page.textContent('[data-testid="pl-status"]'), /^Updated Signed One 1\.1\.0\. It stays off until you allow it\.$/);
        await o.page.click('[data-testid="pl-sheet-enable"]');
        await o.until((i) => window.__pl.list.find((p) => p.id === i).state === 'running', id);
        // with pushes all the time the list still follows
        await o.ev((i) => {
          window.__churn = setInterval(() => window.__pl.change(), 8);
          window.__pl.list.find((p) => p.id === i).state = 'stopped';
        }, id);
        await o.until((i) => document.querySelector(`[data-testid="pl-row-${i}"]`)?.dataset.state === 'stopped', id, 4000);
        await o.ev(() => clearInterval(window.__churn));
      } finally {
        await o.context.close();
      }
    });

    await T('More sounds (D100): a pack in two sizes, Get, its bar, Installed, Remove with the songs; not in Plugins', async () => {
      const pack = (id, label, size) => ({ id, name: 'Concert Grand', version: '1.0.0', description: 'A concert grand that answers the hand.',
        group: 'grand', label, size });
      const full = 'org.example.grand';
      const small = 'org.example.grand-small';
      const o = await open({ plugins: EVERYONE, developer: false, catalog: { ...CATALOG, packs: [pack(full, 'Full', 112503861), pack(small, 'Small', 55076243)] } });
      const row = (re, ms = 5000) => o.until((s) => new RegExp(s).test(document.querySelector('[data-testid="pack-grand"]')?.innerText.replace(/\s+/g, ' ') || ''), re, ms);
      const shot = (n) => o.page.locator('.st-samples').screenshot({ path: path.join(SHOTS, `packs-${n}.png`) });
      const click = (t) => o.page.click(`[data-testid="${t}"]`);
      const light = (on) => themeOf(o, on);
      try {
        await o.show('samples');
        await row('^Concert Grand A concert grand that answers the hand\\. Full · 113 MB Small · 55 MB Get$');
        assert.deepEqual(await o.calls('watch').then((l) => l.at(-1)), [true, 'packs']);
        const box = await o.page.locator(`[data-testid="pack-get-${full}"]`).boundingBox();
        assert.ok(box.height >= 44, `Get is ${box.height} px high`);
        await shot('dark');
        await light(true);
        await shot('light');
        // the small one: Get is all it takes
        await o.page.click('[data-testid="pack-grand"] .seg:nth-child(2)');
        await click(`pack-get-${small}`);
        await o.until((i) => window.__pl.list.some((p) => p.id === i), small);
        await o.ev((i) => window.__plPack(i, { state: 'getting', got: 21e6, total: 55076243 }), small);
        await row('Downloading: 21 MB of 55 MB Cancel$');
        await shot('light-loading');
        await light(false);
        await shot('dark-loading');
        assert.deepEqual(await o.calls('approve'), [], 'no sheet: it asks for nothing');
        await o.ev((i) => window.__plPack(i, { state: 'ready' }), small);
        await row('A\\. Pianist · CC-BY-4\\.0 Full · 113 MB Small · 55 MB Installed Remove…$');
        assert.match(await o.page.textContent('[data-testid="packs-status"]'), /^Concert Grand \(Small\) is in the instrument list, under My Samples\.$/);
        await shot('dark-installed');
        // the other size is still there to get
        await o.page.click('[data-testid="pack-grand"] .seg:nth-child(1)');
        await row('Get$');
        await o.page.click('[data-testid="pack-grand"] .seg:nth-child(2)');
        // Remove names the songs
        await o.ev(() => {
          const st = window.__rig.ctx.store;
          const s = st.get();
          const from = structuredClone(s.songs[s.songOrder[0]]);
          from.patch.slots[0].instrument = { type: 'sampler', id: 'user:gong' };
          st.addSong(from, { name: 'Evening' });
        });
        await click(`pack-remove-${small}`);
        await row('55 MB go to the Trash\\. Used in “Evening”\\. Without it those places are silent\\. Remove Cancel$');
        await shot('dark-remove');
        await click('pack-remove-no');
        await click(`pack-remove-${small}`);
        await click('pack-remove-yes');
        await row('Get$');
        assert.deepEqual(await o.calls('remove'), [[small, true]]);
        // a download that didn't come says why, and Plugins knows nothing of any of it
        await click(`pack-get-${small}`);
        await o.until((i) => window.__pl.list.some((p) => p.id === i), small);
        await o.ev((i) => window.__plPack(i, { state: 'missing', why: 'the Internet connection appears to be offline' }), small);
        await row('It didn’t come: the Internet connection appears to be offline\\. Try again$');
        await o.show('plugins');
        await o.until(() => !!document.querySelector('[data-testid="pl-row-org.example.devone"]'));
        assert.equal(await o.page.locator('[data-testid="pl-list"] [role="listitem"]').count(), 2);
        assert.equal(await o.page.isVisible('[data-testid="pl-bar"]'), false);
      } finally {
        await o.context.close();
      }
      // no packs in the catalogue: no heading
      const e = await open({ plugins: EVERYONE, developer: false, catalog: CATALOG });
      try {
        await e.show('samples');
        await e.until(() => window.__pl.calls.some((c) => c[0] === 'catalog'));
        await e.page.waitForTimeout(100);
        assert.equal(await e.page.isVisible('[data-testid="more-sounds"]'), false);
      } finally {
        await e.context.close();
      }
    });

    await T('Plugins: an older host that only says which are on their way: a moving bar, and it follows an update', async () => {
      const id = 'org.example.signedone';
      const o = await open({ plugins: EVERYONE, developer: false, catalog: CATALOG });
      const label = (want, ms = 5000) => o.until(([i, w]) => document.querySelector(`[data-testid="pl-avail-btn-${i}"]`)?.textContent === w,
        [id, want], ms);
      try {
        await o.ev((i) => {
          const was = window.rig.plugins.catalog;
          window.__on = [i];
          window.rig.plugins.catalog = async (r) => ({ ...await was(r), installing: window.__on });
        }, id);
        await o.show();
        await o.until((i) => document.querySelector(`[data-testid="pl-avail-bar-${i}"] .st-pl-bar-t`)?.textContent === 'Getting Signed One…', id);
        // it is here and waits for the user: no push, no Check again
        await o.ev(() => { window.__on = []; });
        await label('Update');
        const n = (await o.calls('catalog')).length;
        await o.page.waitForTimeout(1500);
        assert.equal((await o.calls('catalog')).length, n, 'then it asks no more');
        // it went in at a quiet moment while the page was open
        await o.ev((i) => {
          window.__pl.list.find((p) => p.id === i).version = '1.1.0';
          window.__pl.catalog.available.find((a) => a.id === i).state = 'installed';
          window.__pl.change();
        }, id);
        await label('Installed');
      } finally {
        await o.context.close();
      }
    });

    await T('Plugins (2.14): a bar at every step, whoever began it, in the rows and on its page, also after Settings was closed', async () => {
      const id = 'org.example.signedone';
      const o = await open({ plugins: EVERYONE, developer: false, catalog: CATALOG });
      // Swift's word (RigPlugins.setWork): in list(), in catalog() and pushed while it is watched
      const work = (w) => o.ev(([i, x]) => {
        const F = window.__pl;
        const p = F.list.find((q) => q.id === i);
        const was = p.work;
        p.work = x;
        F.work = x ? { [i]: x } : {};
        if (F.watching) window.__plBar({ ...(x || was), id: i, over: !x });
      }, [id, w]);
      const bar = (t, text, busy) => o.until(([k, s, b]) => {
        const el = document.querySelector(`[data-testid="${k}"]`);
        if (!el || !el.offsetParent || el.querySelector('.st-pl-bar-t').textContent !== s) return false;
        const [p, m, c] = [el.querySelector('progress'), el.querySelector('.st-pl-busy'), el.querySelector('button')];
        return p.hidden === b && m.hidden === !b && c.hidden === b && (b ? m : p).getBoundingClientRect().width > 100;
      }, [t, text, busy], 5000);
      const everywhere = async (text, busy) => {
        for (const t of [`pl-row-bar-${id}`, `pl-avail-bar-${id}`]) await bar(t, text, busy);
        assert.equal(await o.page.$(`[data-testid="pl-avail-btn-${id}"]`), null, 'no grey button beside it');
      };
      const looks = async (n) => {
        for (const light of [false, true]) {
          await themeOf(o, light);
          await o.page.screenshot({ path: path.join(SHOTS, `plugins214-${n}-${light ? 'light' : 'dark'}.png`) });
        }
        await themeOf(o, false);
      };
      try {
        await o.ev(() => {
          const was = window.rig.plugins.catalog;
          window.__pl.work = {};
          for (const p of window.__pl.list) p.work = null;
          window.rig.plugins.catalog = async (r) => ({ ...await was(r), installing: Object.keys(window.__pl.work), work: window.__pl.work });
        });
        // it began before Settings was open
        await work({ step: 'downloading', got: 42e6, total: 188e6, sounds: 0, auto: true });
        await o.show();
        await everywhere('Downloading Signed One: 42 MB of 188 MB', false);
        await looks('1-downloading');
        await o.page.click(`[data-testid="pl-avail-bar-${id}"] button`);
        assert.deepEqual(await o.calls('cancelDownload'), [[id]], 'Cancel, though Rig began it');
        await work({ step: 'checking', got: 188e6, total: 188e6, sounds: 0, auto: true });
        await everywhere('Unpacking and checking Signed One…', true);
        await looks('2-checking');
        // closed, and opened again at the next step
        await o.page.click('.st-close');
        await o.until(() => !window.__rig.views.settings.isOpen);
        await work({ step: 'installing', got: 0, total: 0, sounds: 0, auto: true });
        await o.show();
        await everywhere('Installing Signed One…', true);
        await o.plPage(id);
        await bar('pl-page-bar', 'Installing Signed One…', true);
        assert.equal(await o.page.$(`[data-testid="pl-update-${id}"]`), null, 'nothing to press meanwhile');
        // it moves; still under Reduce Motion
        const anim = () => o.ev(() => getComputedStyle(document.querySelector('[data-testid="pl-page-bar"] .st-pl-busy i')).animationName);
        assert.equal(await anim(), 'st-pl-busy');
        await o.page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await anim(), 'none');
        await o.page.emulateMedia({ reducedMotion: null });
        await work(null);
        await o.until(() => document.querySelector('[data-testid="pl-page-bar"]').hidden);
        await o.back();
        await o.until((i) => document.querySelector(`[data-testid="pl-avail-btn-${i}"]`)?.textContent === 'Update'
          && !document.querySelector(`[data-testid="pl-row-bar-${i}"]`), id);
      } finally {
        await o.context.close();
      }
    });

    await T('Plugins (2.14): an update that waits says for what; Update now asks first if something plays, never under Lock', async () => {
      const id = 'org.example.signedone';
      const upd = { version: '1.1.0', pending: true, needsApproval: false, ready: true, size: 188e6, soundsToCome: 0, waits: ['window', 'plays'] };
      const o = await open({ plugins: EVERYONE.map((p) => (p.id === id ? { ...p, state: 'running', work: null, update: upd,
        permissions: { notify: true, play: true }, approved: { notify: true, play: true }, status: { state: 'ok', text: 'Stopped' } } : p)),
      developer: false, catalog: { ...CATALOG, permissions: { ...CATALOG.permissions, [id]: { notify: true, play: true } } } });
      const text = (t) => o.page.textContent(`[data-testid="${t}"]`);
      const line = (re) => o.until(([t, s]) => new RegExp(s).test(document.querySelector(`[data-testid="${t}"]`)?.textContent || ''),
        [`pl-update-line-${id}`, re], 8000);
      const why = (l) => o.ev((x) => { window.__rigShell = { ...window.__rigShell, pluginQuietWhy: () => x }; }, l);
      const looks = async (n) => {
        for (const light of [false, true]) {
          await themeOf(o, light);
          await o.page.screenshot({ path: path.join(SHOTS, `plugins214-${n}-${light ? 'light' : 'dark'}.png`) });
        }
        await themeOf(o, false);
      };
      try {
        await why(['played', 'drone']);
        await o.show();
        await o.until((i) => document.querySelector(`[data-testid="pl-line-${i}"]`)?.textContent === 'Not playing', id);
        assert.equal(await text(`pl-state-${id}`), 'On', 'On · Not playing, not Running · Stopped');
        await o.plPage(id);
        await line('^Version 1\\.1\\.0 has been downloaded\\. It will be installed by itself once its window is closed, Signed One has stopped '
          + 'playing, the drone is off and nobody has played for two minutes\\. To install it now, choose Update now\\.$');
        assert.equal(await text(`pl-light-${id}`), 'Not playing');
        assert.equal(await text(`pl-update-${id}`), 'Update now');
        await looks('3-waits');
        // something plays: asked first, and No changes nothing
        await o.page.click(`[data-testid="pl-update-${id}"]`);
        assert.equal(await text('pl-update-ask'), 'Signed One will stop for a moment and then start again. Its window will close. What it is playing '
          + 'will end. Everything else will keep playing.');
        await looks('4-asks');
        await o.page.click('[data-testid="pl-update-no"]');
        assert.deepEqual(await o.calls('installAvailable'), []);
        // Perform was locked meanwhile (from the phone): neither the button nor a yes that was already on show
        await o.page.click(`[data-testid="pl-update-${id}"]`);
        await o.ev(() => { window.__rig.ctx.store.set('settings.performLock', true); });
        await o.page.click('[data-testid="pl-update-yes"]');
        await o.until(() => document.querySelector('[data-testid="pl-page-status"]').textContent === 'Perform is locked. Unlock it to update a plugin.');
        assert.deepEqual(await o.calls('installAvailable'), []);
        await o.ev(() => window.__pl.change());
        await o.until((i) => document.querySelector(`[data-testid="pl-update-${i}"]`)?.disabled, id);
        await o.ev(() => {
          window.__rig.ctx.store.set('settings.performLock', false);
          window.__pl.change();
        });
        await o.until((i) => document.querySelector(`[data-testid="pl-update-${i}"]`)?.disabled === false, id);
        // yes: the copy that is here goes in, no download is shown
        await o.ev((i) => {
          const was = window.rig.plugins.installAvailable;
          window.rig.plugins.installAvailable = async (x) => {
            window.__line = document.querySelector('[data-testid="pl-page-bar"] .st-pl-bar-t').textContent;
            const p = window.__pl.list.find((q) => q.id === i);
            const old = { state: p.state };
            const r = await was(x);
            return { ...r, old };
          };
          // it is off until the page switches it on again: that must not show
          const on = window.rig.plugins.setEnabled;
          window.rig.plugins.setEnabled = async (...a) => {
            await new Promise((r) => setTimeout(r, 400));
            const at = (t) => document.querySelector(`[data-testid="${t}"]`);
            window.__between = [at(`pl-page-state-${i}`)?.textContent, !!at(`pl-enable-${i}`), at('pl-page-bar')?.hidden,
              window.__pl.list.find((q) => q.id === i).enabled];
            return on(...a);
          };
        }, id);
        await o.page.click(`[data-testid="pl-update-${id}"]`);
        await o.page.click('[data-testid="pl-update-yes"]');
        await o.until((i) => { const p = window.__pl.list.find((q) => q.id === i); return p.version === '1.1.0' && p.state === 'running'; }, id);
        assert.equal(await o.ev(() => window.__line), 'Installing Signed One…');
        assert.deepEqual(await o.ev(() => window.__between), ['Updating…', false, false, false], 'never “Disabled” in between');
        await o.until((i) => document.querySelector(`[data-testid="pl-page-state-${i}"]`)?.textContent === 'On'
          && document.querySelector('[data-testid="pl-page-bar"]').hidden, id);
        await o.until(() => document.querySelector('[data-testid="pl-page-status"]').textContent === 'Updated Signed One 1.1.0. It asks for nothing new.');
      } finally {
        await o.context.close();
      }
      // nothing would be interrupted: no question; and its sounds are here, so the bar doesn't count them
      const sounds = { name: 'Bells', version: '1.0.0', size: 91e6, bytes: 95e6, state: 'ready', wanted: true, can: true, got: 0, total: 0, why: null };
      const q = await open({ plugins: EVERYONE.map((p) => (p.id === id ? { ...p, soundPack: sounds } : p)), developer: false,
        catalog: { ...CATALOG, available: [offer(id, { name: 'Signed One', version: '1.1.0', state: 'update', installed: '1.0.0', size: 188e6,
          soundPack: { name: 'Bells', version: '1.0.0', size: 91e6 } })] } });
      try {
        await q.ev(() => {
          const was = window.rig.plugins.installAvailable;
          window.rig.plugins.installAvailable = async (x) => {
            await new Promise((r) => { window.__go = r; });
            return was(x);
          };
        });
        await q.show();
        await q.page.click(`[data-testid="pl-avail-btn-${id}"]`);
        await q.until((i) => document.querySelector(`[data-testid="pl-avail-bar-${i}"] .st-pl-bar-t`)?.textContent === 'Downloading Signed One, 188 MB…', id);
        await q.ev(() => window.__go());
      } finally {
        await q.context.close();
      }
    });

    await T('Plugins (DELTA, 2.14.1): Update names no size before the host knows how much has to come', async () => {
      const id = 'org.example.signedone';
      const update = { version: '1.1.0', pending: false, needsApproval: false, ready: false, canBeLess: true, size: 188e6, soundsToCome: 91e6, waits: [] };
      const q = await open({ plugins: EVERYONE.map((p) => (p.id === id ? { ...p, update } : p)), developer: false,
        catalog: { ...CATALOG, available: [offer(id, { name: 'Signed One', version: '1.1.0', state: 'update', installed: '1.0.0', size: 188e6 })] } });
      const bar = (want, busy) => q.until(([i, t, b]) => {
        const el = document.querySelector(`[data-testid="pl-row-bar-${i}"]`);
        return el?.querySelector('.st-pl-bar-t')?.textContent === t && el.querySelector('progress').hidden === b;
      }, [id, want, busy]);
      try {
        await q.ev(() => {
          const was = window.rig.plugins.installAvailable;
          window.rig.plugins.installAvailable = async (x) => {
            await new Promise((r) => { window.__go = r; });
            return was(x);
          };
        });
        await q.show();
        await q.page.click(`[data-testid="pl-avail-btn-${id}"]`);
        await bar('Downloading Signed One…', true);
        await q.ev((i) => window.__plBar({ id: i, step: 'downloading', got: 1e6, total: 92e6, sounds: 91e6, atMost: true, over: false }), id);
        await bar('Downloading Signed One and its sounds: 1 MB of at most 92 MB', false);
        await q.ev((i) => window.__plBar({ id: i, step: 'downloading', got: 3e6, total: 12e6, sounds: 11e6, atMost: false, over: false }), id);
        await bar('Downloading Signed One and its sounds: 3 MB of 12 MB', false);
        await q.ev(() => window.__go());
      } finally {
        await q.context.close();
      }
    });

    await T('Plugins (LAST28): many controls are one line in the sheet, their names behind Show',
      async () => {
        const id = 'org.example.moods';
        const names = Array.from({ length: 29 }, (_, i) => ({ name: `m${i}`, label: `Mood ${i + 1}` }));
        const o = await open({ plugins: [], developer: false, catalog: { permissions: { [id]: { notify: true, exports: names } },
          available: [offer(id, { name: 'Moods', version: '1.3.0', size: 1e6 })] } });
        try {
          await o.show();
          await o.page.click(`[data-testid="pl-avail-btn-${id}"]`);
          const line = o.page.locator('[data-testid="pl-perms"] [data-perm="exports"]');
          await line.waitFor();
          assert.equal(await line.count(), 1);
          assert.equal((await line.locator('summary').textContent()).trim(), 'Add 29 controls to MIDI Learn and pedals');
          assert.equal(await line.locator('li').first().isVisible(), false);
          await o.page.screenshot({ path: path.join(SHOTS, 'last28-sheet.png') });
          await line.locator('summary').click();
          assert.deepEqual([await line.locator('li').count(), await line.locator('li').nth(28).textContent()], [29, 'Mood 29']);
          assert.equal(await line.locator('li').nth(28).isVisible(), true);
          await o.page.screenshot({ path: path.join(SHOTS, 'last28-sheet-open.png') });
          await o.page.click('[data-testid="pl-sheet-enable"]');
          // the same line on its page, open through a redraw
          await o.plPage(id);
          const there = o.page.locator('[data-testid="pl-page-perms"] [data-perm="exports"] details');
          await there.locator('summary').click();
          await o.ev(() => window.__pl.change());
          await o.page.waitForTimeout(500);
          assert.equal(await there.locator('li').first().isVisible(), true, 'still open');
        } finally {
          await o.context.close();
        }
      });

    await T('Plugins, the sounds that come with one (D96): one Install, the sheet’s line, one bar, without them, later, Remove',
      async () => {
        const id = 'org.example.moods';
        const size = 155e6;
        const catalog = { available: [offer(id, { name: 'Moods', version: '1.3.0', size: 68e6,
          soundPack: { name: 'Test sounds', version: '1.3.0', size } })], permissions: { [id]: { notify: true } } };
        const o = await open({ plugins: [], developer: false, catalog });
        const text = (t) => o.page.textContent(`[data-testid="${t}"]`);
        const line = (t, re) => o.until(([i, s]) => new RegExp(s).test(document.querySelector(`[data-testid="${i}"]`)
          ?.textContent || ''), [t, re]);
        const shown = (t) => o.page.isVisible(`[data-testid="${t}"]`);
        const shot = (n) => o.page.screenshot({ path: path.join(SHOTS, `plugsounds-${n}.png`) });
        const pack = (v) => o.ev(([i, x]) => window.__plPack(i, x), [id, v]);
        try {
          await o.show();
          await line(`pl-avail-sounds-${id}`, '^Comes with its own sounds: 155 MB for My Samples, if you want them\\.$');
          await shot('1-available');
          // Install: one bar for both from the start
          await o.ev((i) => {
            const was = window.rig.plugins.installAvailable;
            window.rig.plugins.installAvailable = async (x) => {
              await new Promise((r) => { window.__go = r; });
              return was(x);
            };
          }, id);
          await o.page.click(`[data-testid="pl-avail-btn-${id}"]`);
          await o.until(() => !!window.__go);
          await o.ev((i) => window.__plBar({ id: i, got: 30e6, total: 223e6, over: false }), id);
          await line(`pl-avail-bar-${id}`, '^Downloading Moods and its sounds: 30 MB of 223 MB');
          await shot('2-plugin');
          await o.ev(() => window.__go());
          await line('pl-perms', 'Bring its own sounds, 155 MB, into My Samples$');
          assert.equal(await text('pl-sheet-nosounds'), 'Without the sounds');
          await shot('3-sheet');
          await o.page.click('[data-testid="pl-sheet-enable"]');
          await o.until((i) => window.__pl.list.find((p) => p.id === i)?.soundPack.state === 'getting', id);
          assert.deepEqual(await o.calls('approve'), [[id, '1.3.0', true]]);
          await o.ev((i) => window.__plBar({ id: i, got: 152e6, total: 223e6, over: false }), id);
          await line(`pl-row-bar-${id}`, '^Downloading Moods and its sounds: 152 MB of 223 MB');
          assert.ok(Math.abs(await o.ev((i) => document.querySelector(`[data-testid="pl-row-bar-${i}"] progress`).value, id) - 152 / 223) < 0.001);
          assert.equal(await o.ev((i) => window.__pl.list.find((p) => p.id === i).state, id), 'running', 'it plays meanwhile');
          await shot('4-sounds');
          await o.plPage(id);
          await line('pl-page-bar', '^Downloading Moods and its sounds: 152 MB of 223 MB');
          await line(`pl-pack-${id}`, '^Its sounds are on their way to My Samples');
          await shot('5-page');
          await pack({ state: 'ready', got: 0, total: 0 });
          await line('pl-page-status', '^Moods’s sounds are in My Samples\\.$');
          await line(`pl-pack-${id}`, '^“Test sounds” is in My Samples, 161 MB\\.$');
          assert.equal(await shown('pl-page-bar'), false);
          // what can come of it later
          await pack({ state: 'old', why: 'the Internet connection appears to be offline' });
          await line(`pl-pack-${id}`, 'didn’t come: the Internet connection appears to be offline\\. The ones it has stay');
          await o.page.click(`[data-testid="pl-pack-get-${id}"]`);
          await o.until(() => window.__pl.calls.some((c) => c[0] === 'getSounds'));
          await o.page.click('[data-testid="pl-page-bar"] [data-testid="pl-bar-cancel"]');
          await line(`pl-pack-${id}`, '^Its own sounds aren’t in My Samples\\. It plays without them\\.$');
          assert.equal(await text(`pl-pack-get-${id}`), 'Get its sounds (155 MB)');
          assert.equal(await text('pl-page-status'), 'Moods goes on without its sounds.');
          // a folder that isn't Rig's: only on the user's word
          await pack({ state: 'changed' });
          await line(`pl-pack-${id}`, 'isn’t as it came, so Worship Rig leaves it alone');
          await o.page.click(`[data-testid="pl-pack-get-${id}"]`);
          assert.match(await text('pl-overlay-body'), /^Your folder “Test sounds” goes to the Trash/);
          assert.deepEqual(await o.calls('replaceSounds'), []);
          await o.page.click('[data-testid="pl-replace-confirm"]');
          await o.until(() => window.__pl.calls.some((c) => c[0] === 'replaceSounds'));
          await pack({ state: 'ready' });
          await line(`pl-pack-${id}`, 'is in My Samples');
          // Remove: asked once, with the songs that use them
          await o.ev(() => {
            const st = window.__rig.ctx.store;
            const s = st.get();
            const from = structuredClone(s.songs[s.songOrder[0]]);
            from.patch.slots[0].instrument = { type: 'sampler', id: 'user:gong' };
            st.addSong(from, { name: 'Evening' });
          });
          await o.page.click(`[data-testid="pl-remove-${id}"]`);
          await o.until(() => !document.querySelector('[data-testid="pl-remove-sounds"]').hidden);
          assert.match(await text('pl-remove-sounds'), /Also move its sounds, “Test sounds” \(161 MB\), to the Trash/);
          assert.match(await text('pl-remove-songs'), /^Used in “Evening”\. Without the sounds those places are silent\.$/);
          assert.equal(await o.page.isChecked('[data-testid="pl-remove-sounds-box"]'), false);
          await shot('6-remove');
          await o.page.check('[data-testid="pl-remove-sounds-box"]');
          await o.page.click('[data-testid="pl-remove-confirm"]');
          await line('pl-status', '^Removed Moods\\. Its sounds are in the Trash\\.$');
          assert.deepEqual(await o.calls('remove'), [[id, true]]);
        } finally {
          await o.context.close();
        }
        // "Without the sounds": nothing is fetched
        const w = await open({ plugins: [], developer: false, catalog: JSON.parse(JSON.stringify({ ...catalog, available: catalog.available.map((a) => ({ ...a, state: 'install' })) })) });
        try {
          await w.show();
          await w.page.click(`[data-testid="pl-avail-btn-${id}"]`);
          await w.page.click('[data-testid="pl-sheet-nosounds"]');
          await w.until((i) => window.__pl.list.find((p) => p.id === i)?.enabled, id);
          assert.deepEqual(await w.calls('approve'), [[id, '1.3.0', false]]);
          assert.deepEqual(await w.calls('getSounds'), []);
        } finally {
          await w.context.close();
        }
      });

    await T('Plugins, nothing installed (switch off): the empty line points at Available and Add from a folder',
      async () => {
        for (const [catalog, want] of [[CATALOG, 'No plugins yet. Install one from Available, or add one from a '
          + 'folder.'], [null, 'No plugins yet. Add one from a folder.']]) {
          const o = await open({ plugins: [], developer: false, catalog });
          try {
            await o.show();
            await o.until(() => !!document.querySelector('[data-testid="pl-empty"]'));
            assert.equal(await o.page.textContent('[data-testid="pl-empty"]'), want);
            assert.doesNotMatch(await o.page.innerText('[data-testid="settings-plugins"]'), /developer switch/);
            assert.equal(await o.page.isVisible('[data-testid="pl-install"]'), true);
          } finally {
            await o.context.close();
          }
        }
      });

    const on = await open({ plugins: FAKE_PLUGINS, problems: { 'org.example.broken': 'manifest.json changed since it '
      + 'was installed' } });
    const { page, ev, until, show, calls, requests, plPage, back } = on;
    const rowState = (id) => page.getAttribute(`[data-testid="pl-row-${id}"]`, 'data-state');
    const status = () => page.textContent('[data-testid="pl-status"]');
    const closeSettings = async () => {
      await page.click('.st-close');
      await until(() => document.getElementById('view-settings').hidden);
    };

    await T('Plugins, switch on: a category before About; the module loads when it is first shown', async () => {
      assert.ok(!requests.some((u) => /settings-plugins/.test(u)), 'not loaded before it is shown');
      await show('about');
      const tabs = await ev(() => [...document.querySelectorAll('#view-settings [role=tab]')]
        .map((t) => t.dataset.cat));
      assert.deepEqual(tabs.slice(-2), ['plugins', 'about']);
      await page.click('[data-testid="settings-tab-plugins"]');
      await until(() => !!document.querySelector('[data-testid="pl-row-org.example.running"]'));
      assert.ok(requests.some((u) => u.endsWith('/views/settings-plugins.js')));
      // PL4 review N9: Swift is asked for change pushes only while the category is on show
      const watching = () => ev(() => window.__pl.watching);
      await until(() => window.__pl.watching === true);
      await page.click('[data-testid="settings-tab-about"]');
      assert.equal(await watching(), false, 'another category: no pushes');
      await page.click('[data-testid="settings-tab-plugins"]');
      assert.equal(await watching(), true);
      await closeSettings();
      assert.equal(await watching(), false, 'Settings closed: no pushes');
    });

    await T('Plugins: the list shows each state, the version, the badge and one line (light, last error); the page '
      + 'the id and the full error', async () => {
        await show();
        await until(() => !!document.querySelector('[data-testid="pl-row-org.example.broken"]'));
        const want = { 'org.example.running': 'running', 'org.example.stopped': 'stopped',
          'org.example.disabled': 'disabled', 'org.example.suspended': 'suspended',
          'org.example.crashed': 'crashed-stopped', 'org.example.broken': 'broken' };
        for (const [id, st] of Object.entries(want)) assert.equal(await rowState(id), st, id);
        assert.equal(await page.textContent('[data-testid="pl-state-org.example.running"]'), 'On');
        assert.equal(await page.textContent('[data-testid="pl-state-org.example.disabled"]'), 'Disabled');
        assert.equal(await page.textContent('[data-testid="pl-state-org.example.suspended"]'),
          'Suspended until Rig restarts');
        assert.equal(await page.textContent('[data-testid="pl-state-org.example.crashed"]'), 'Stopped after crashing');
        // SETTINGS2: one line per row: the last error, the plugin's own light
        assert.equal(await page.textContent('[data-testid="pl-line-org.example.crashed"]'),
          'Last error: stopped after 3 failures in 10 minutes: the web content process ended');
        assert.equal(await page.getAttribute('[data-testid="pl-line-org.example.crashed"]', 'data-tone'), 'bad');
        assert.match(await page.textContent('[data-testid="pl-line-org.example.suspended"]'), /rate-limited/);
        assert.equal(await page.textContent('[data-testid="pl-line-org.example.running"]'), 'Connected');
        const row = await page.textContent('[data-testid="pl-row-org.example.stopped"]');
        assert.match(row, /Stopped One/);
        assert.match(row, /1\.0\.0/);
        assert.match(row, /From a folder/);
        assert.match(row, /On/, 'its switch');
        // a row is compact: no buttons but its page and its switch (Run, Settings, Log … are on the page)
        assert.deepEqual(await ev(() => [...document.querySelectorAll('[data-testid="pl-row-org.example.stopped"] '
          + 'button')].map((b) => b.dataset.testid)), ['pl-open-org.example.stopped', 'pl-switch-org.example.stopped']);
        // the page: the id, the full error, the light
        await plPage('org.example.crashed');
        assert.equal(await page.textContent('[data-testid="pl-error-org.example.crashed"]'),
          'Last error: stopped after 3 failures in 10 minutes: the web content process ended');
        assert.match(await page.textContent('[data-testid="pl-page-head"]'), /org\.example\.crashed/);
        await back();
        await plPage('org.example.suspended');
        assert.match(await page.textContent('[data-testid="pl-error-org.example.suspended"]'), /rate-limited/);
        await back();
        await plPage('org.example.running');
        assert.equal(await page.textContent('[data-testid="pl-light-org.example.running"]'), 'Connected');
        await back();
        assert.match(await page.textContent('[data-testid="pl-row-org.example.broken"]'), /manifest\.json changed/);
        assert.equal(await page.isHidden('[data-testid="pl-safe-start"]'), true, 'no safe-start line normally');
        await page.locator('[data-testid="settings-panel-plugins"]').screenshot({
          path: path.join(SHOTS, 'mac-plugins-list.png') });
        await closeSettings();
      });

    await T('Plugins: Run / Stop / Disable on its page; Run waits for a required setting', async () => {
      await show();
      await plPage('org.example.stopped');
      await page.click('[data-testid="pl-run-org.example.stopped"]');
      await until(() => document.querySelector('[data-testid="pl-row-org.example.stopped"]')?.dataset.state
        === 'running');
      // REAL22: it is up: "Starting …" doesn't stay beside Running
      await until(() => document.querySelector('[data-testid="pl-page-state-org.example.stopped"]')?.textContent
        === 'On' && document.querySelector('[data-testid="pl-page-status"]').textContent === '');
      await page.click('[data-testid="pl-stop-org.example.stopped"]');
      await until(() => document.querySelector('[data-testid="pl-row-org.example.stopped"]')?.dataset.state
        === 'stopped');
      await page.click('[data-testid="pl-disable-org.example.stopped"]');
      await until(() => document.querySelector('[data-testid="pl-row-org.example.stopped"]')?.dataset.state
        === 'disabled');
      // the same permissions as approved: Enable needs no sheet, and an integration starts (REAL22: it said On but
      // stayed Stopped until Run)
      await page.click('[data-testid="pl-enable-org.example.stopped"]');
      await until(() => document.querySelector('[data-testid="pl-row-org.example.stopped"]')?.dataset.state
        === 'running');
      assert.equal(await page.isHidden('[data-testid="pl-overlay"]'), true);
      assert.deepEqual(await calls('start'), [['org.example.stopped'], ['org.example.stopped']]);
      assert.deepEqual(await calls('stop'), [['org.example.stopped']]);
      assert.deepEqual(await calls('setEnabled'), [['org.example.stopped', false], ['org.example.stopped', true]]);
      await back();
      // a required secret not set: Run is disabled and the row and the page say why
      await ev(() => {
        window.__pl.list.find((p) => p.id === 'org.example.secret').missing = ['API token'];
        delete window.__pl.secrets['org.example.secret'];
        window.__pl.change();
      });
      await until(() => /^Needs settings: API token\.$/.test(document.querySelector(
        '[data-testid="pl-line-org.example.secret"]')?.textContent || ''));
      await plPage('org.example.secret');
      await until(() => !!document.querySelector('[data-testid="pl-missing-org.example.secret"]'));
      assert.equal(await page.isDisabled('[data-testid="pl-run-org.example.secret"]'), true);
      assert.equal(await page.textContent('[data-testid="pl-missing-org.example.secret"]'),
        'Needs settings before it can run: API token.');
      // SETFLOWTEST: saving the one missing setting starts the enabled, approved integration (as Run would)
      const starts = (await calls('start')).length;
      await until(() => !!document.querySelector('[data-testid="pl-field-token"]')); // the form is on the page
      await page.fill('[data-testid="pl-field-token"]', 'a-new-token');
      await page.click('[data-testid="pl-form-save"]');
      await until(() => window.__pl.calls.filter((c) => c[0] === 'start').length > 0
        && !document.querySelector('[data-testid="pl-missing-org.example.secret"]'));
      assert.deepEqual((await calls('start')).slice(starts), [['org.example.secret']]);
      // put the fake back as the next tests expect it (no save or start of this plugin, stopped, no secret)
      await ev(() => {
        const F = window.__pl;
        F.calls = F.calls.filter((c) => !(['saveSettings', 'start'].includes(c[0]) && c[1] === 'org.example.secret'));
        Object.assign(F.list.find((p) => p.id === 'org.example.secret'), { state: 'stopped', missing: ['API token'] });
        delete F.secrets['org.example.secret'];
        delete F.values['org.example.secret'];
        F.change();
      });
      await closeSettings();
    });

    await T('Plugins: Install from folder → the permission sheet lists every grant; nothing is enabled before Allow',
      async () => {
        await ev((perms) => {
          window.__pl.next = { ...window.__pl.list[0], id: 'org.example.new', name: 'New Importer', kind: 'importer',
            version: '1.0.0', permissions: perms, approved: null, status: null, settings: [], author: 'Someone' };
        }, NEW_PERMS);
        await show();
        await page.click('[data-testid="pl-install"]');
        await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
        const lines = await page.$$eval('[data-testid="pl-perms"] li', (l) => l.map((x) => x.textContent));
        assert.deepEqual(lines, permissionLines(NEW_PERMS, 'importer').map((l) => l.text), 'every grant, in words');
        assert.ok(lines.includes('Add instruments to My Samples (up to 40 GB)'));
        assert.equal(lines.at(-1), 'Add a tab to Perform’s sidebar', 'PANELS: the panel permission’s line');
        assert.equal(lines.length, 5);
        assert.equal(await page.textContent('[data-testid="pl-sheet-unsigned"]'), FOLDER_LINE);
        assert.equal(await page.textContent('[data-testid="pl-sheet-ask"]'), 'If you allow it, it can:');
        // installed and listed, but off: no approve, no enable, no start while the sheet is up
        assert.equal(await rowState('org.example.new'), 'disabled');
        assert.deepEqual(await calls('approve'), []);
        assert.equal((await calls('setEnabled')).filter((c) => c[0] === 'org.example.new').length, 0);
        await ev(() => document.activeElement?.blur?.());
        await page.locator('[data-testid="pl-overlay"] .st-pl-card').screenshot({
          path: path.join(SHOTS, 'mac-plugins-sheet.png') });
        // Esc closes the sheet only (Settings stays open), and the plugin stays off
        await page.keyboard.press('Escape');
        await until(() => document.querySelector('[data-testid="pl-overlay"]').hidden);
        assert.equal(await ev(() => window.__rig.views.settings.isOpen), true, 'Settings is still open');
        assert.equal(await rowState('org.example.new'), 'disabled');
        assert.deepEqual(await calls('approve'), []);
        // SETTINGS2: the row's switch opens the sheet again (never approved); Not now keeps it off
        await page.click('[data-testid="pl-switch-org.example.new"]');
        await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
        await page.click('[data-testid="pl-sheet-cancel"]');
        assert.equal(await rowState('org.example.new'), 'disabled');
        assert.deepEqual(await calls('approve'), []);
        assert.deepEqual((await calls('setEnabled')).filter((c) => c[0] === 'org.example.new'), [],
          'Enable went to the sheet, not to setEnabled');
        // Allow: approved for the version the sheet showed, and enabled
        await page.click('[data-testid="pl-switch-org.example.new"]');
        await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
        await page.click('[data-testid="pl-sheet-enable"]');
        await until(() => document.querySelector('[data-testid="pl-row-org.example.new"]')?.dataset.state
          === 'stopped');
        assert.deepEqual(await calls('approve'), [['org.example.new', '1.0.0']]);
        await closeSettings();
      });

    await T('Plugins: an upgrade shows only its new permissions; one asking for nothing new is enabled again quietly',
      async () => {
        const more = { ...NEW_PERMS, write: ['samples', 'pads'] };
        await ev((perms) => {
          window.__pl.next = { ...window.__pl.list.find((p) => p.id === 'org.example.new'), version: '1.1.0',
            permissions: perms };
        }, more);
        await show();
        await page.click('[data-testid="pl-install"]');
        await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
        assert.equal(await page.textContent('[data-testid="pl-sheet-ask"]'),
          'Version 1.1.0 asks for 1 new permission:');
        assert.deepEqual(await page.$$eval('[data-testid="pl-perms"] li', (l) => l.map((x) => x.textContent)),
          ['Add pads to My Pads (up to 40 GB a run, in all)']);
        assert.equal(await rowState('org.example.new'), 'disabled', 'the upgrade landed disabled (S1)');
        await page.click('[data-testid="pl-sheet-enable"]');
        await until(() => document.querySelector('[data-testid="pl-row-org.example.new"]')?.dataset.state
          === 'stopped');
        assert.deepEqual((await calls('approve')).at(-1), ['org.example.new', '1.1.0']);
        assert.deepEqual(await ev(() => window.__pl.approvedShown), more, 'N1: Allow names what the sheet showed');
        // 1.1.1, the same permissions, over a running copy: no sheet; enabled and started again
        await plPage('org.example.new');
        await page.click('[data-testid="pl-run-org.example.new"]');
        await until(() => document.querySelector('[data-testid="pl-row-org.example.new"]')?.dataset.state
          === 'running');
        await back();
        await ev((perms) => {
          window.__pl.next = { ...window.__pl.list.find((p) => p.id === 'org.example.new'), version: '1.1.1',
            permissions: perms };
        }, more);
        const approvals = (await calls('approve')).length;
        await page.click('[data-testid="pl-install"]');
        await until(() => /asks for nothing new/.test(document.querySelector('[data-testid="pl-status"]').textContent));
        await until(() => document.querySelector('[data-testid="pl-row-org.example.new"]')?.dataset.state
          === 'running');
        assert.equal(await page.isHidden('[data-testid="pl-overlay"]'), true, 'no sheet');
        assert.equal((await calls('approve')).length, approvals);
        assert.deepEqual((await calls('setEnabled')).at(-1), ['org.example.new', true]);
        // PL4 review N8: one the user had disabled stays off; a refusal is said, not hidden (SETTINGS2: the switch)
        await page.click('[data-testid="pl-switch-org.example.new"]');
        await until(() => document.querySelector('[data-testid="pl-row-org.example.new"]')?.dataset.state
          === 'disabled');
        const enables = (await calls('setEnabled')).length;
        await ev((perms) => {
          window.__pl.next = { ...window.__pl.list.find((p) => p.id === 'org.example.new'), version: '1.1.2',
            permissions: perms };
        }, more);
        await page.click('[data-testid="pl-install"]');
        await until(() => /1\.1\.2/.test(document.querySelector('[data-testid="pl-status"]').textContent));
        assert.equal(await status(), 'Updated New Importer 1.1.2. It asks for nothing new. It stays off, as it was.');
        assert.equal((await calls('setEnabled')).length, enables, 'a disabled plugin is not enabled by an upgrade');
        assert.equal(await rowState('org.example.new'), 'disabled');
        await ev(() => {
          window.__pl.list.find((p) => p.id === 'org.example.new').enabled = true;
          window.__pl.refuseEnable = true;
          window.__pl.next = { ...window.__pl.list.find((p) => p.id === 'org.example.new'), version: '1.1.3' };
        });
        await ev(() => window.__pl.change());
        await until(() => document.querySelector('[data-testid="pl-row-org.example.new"]')?.dataset.state
          === 'stopped');
        await page.click('[data-testid="pl-install"]');
        await until(() => /1\.1\.3/.test(document.querySelector('[data-testid="pl-status"]').textContent));
        assert.equal(await status(), 'Updated New Importer 1.1.3. It asks for nothing new. It stays off: '
          + 'needs approval.');
        await ev(() => { window.__pl.refuseEnable = false; });
        // a refused folder says why; a cancelled panel says nothing
        await ev(() => { window.__pl.next = { error: 'manifest.json: unknown field "network"' }; });
        await page.click('[data-testid="pl-install"]');
        await until(() => /Not installed/.test(document.querySelector('[data-testid="pl-status"]').textContent));
        assert.equal(await status(), 'Not installed: manifest.json: unknown field "network".');
        await closeSettings();
      });

    await T('Plugins: settings form on its page, from the manifest; a secret is write-only and never rendered back',
      async () => {
      await ev(() => {
        window.__pl.secrets['org.example.secret'] = { token: 'hunter22-STORED-SECRET' };
        window.__pl.list.find((p) => p.id === 'org.example.secret').missing = [];
        window.__pl.change();
      });
      await show();
      await plPage('org.example.secret');
      await until(() => !!document.querySelector('[data-testid="pl-field-token"]'));
      const html = () => ev(() => document.documentElement.outerHTML);
      const vals = () => ev(() => [...document.querySelectorAll('input, textarea, select')].map((x) => x.value));
      const saves = async () => (await calls('saveSettings')).length;
      // SETTINGS2: Save draws the form again from what is stored (its rows are new nodes)
      const gen = () => ev(() => Number(document.querySelector('[data-testid="pl-form"]')?.dataset.gen || 0));
      const saved = async (n, g0) => {
        await until((k) => window.__pl.calls.filter((c) => c[0] === 'saveSettings').length === k, n);
        await until((g) => Number(document.querySelector('[data-testid="pl-form"]')?.dataset.gen || 0) > g, g0);
      };
      assert.equal(await page.inputValue('[data-testid="pl-field-token"]'), '');
      assert.equal(await page.getAttribute('[data-testid="pl-field-token"]', 'type'), 'password');
      assert.equal(await page.getAttribute('[data-testid="pl-field-token"]', 'placeholder'), 'Saved (type to replace)');
      assert.ok(!(await html()).includes(STORED_SECRET) && !(await vals()).includes(STORED_SECRET));
      assert.equal(await page.inputValue('[data-testid="pl-field-n"]'), '3');
      assert.equal(await page.inputValue('[data-testid="pl-field-mode"]'), 'a');
      // REAL22: not WebKit's own menu button, which ignores min-height (22 px in the Mac app)
      assert.deepEqual(await ev(() => {
        const e = document.querySelector('[data-testid="pl-field-mode"]');
        return [getComputedStyle(e).appearance, e.getBoundingClientRect().height >= 32];
      }), ['none', true]);
      // even a host that sent the value back (RigPluginForm.view never does) gets an empty box (Undo changes reads
      // the stored values again)
      await ev(() => { window.__pl.leak = true; });
      const g0 = await gen();
      await page.click('[data-testid="pl-form-cancel"]');
      await until((g) => Number(document.querySelector('[data-testid="pl-form"]')?.dataset.gen || 0) > g, g0);
      assert.equal(await page.inputValue('[data-testid="pl-field-token"]'), '');
      assert.ok(!(await html()).includes(STORED_SECRET) && !(await vals()).includes(STORED_SECRET), 'leaked value');
      await ev(() => { window.__pl.leak = false; });
      // a bad number: shown at the field, nothing saved
      await page.fill('[data-testid="pl-field-n"]', '12');
      await page.click('[data-testid="pl-form-save"]');
      assert.equal(await page.textContent('[data-testid="pl-ferr-n"]'), 'At most 10.');
      assert.deepEqual(await calls('saveSettings'), []);
      // Undo changes puts back what is stored
      await page.click('[data-testid="pl-form-cancel"]');
      await until(() => document.querySelector('[data-testid="pl-field-n"]')?.value === '3');
      // a new secret and values: saved; the secret goes once, and the box never shows it again
      const typed = 'typed-NEW-secret-42';
      await page.fill('[data-testid="pl-field-n"]', '7');
      await page.selectOption('[data-testid="pl-field-mode"]', 'b');
      await page.fill('[data-testid="pl-field-token"]', typed);
      const g1 = await gen();
      await page.click('[data-testid="pl-form-save"]');
      await saved(1, g1);
      assert.deepEqual(await calls('saveSettings'), [['org.example.secret', { n: 7, mode: 'b' },
        { token: `<${typed.length} chars>` }]]);
      assert.equal(await page.inputValue('[data-testid="pl-field-token"]'), '');
      assert.equal(await page.inputValue('[data-testid="pl-field-n"]'), '7');
      assert.ok(!(await html()).includes(typed) && !(await vals()).includes(typed), 'never rendered back');
      assert.ok(!(await html()).includes(STORED_SECRET));
      await ev(() => document.activeElement?.blur?.());
      await page.locator('[data-testid="pl-sec-settings"]').screenshot({
        path: path.join(SHOTS, 'mac-plugins-settings.png') });
      // left empty: the stored secret is kept (not sent); Clear sends null
      const g2 = await gen();
      await page.click('[data-testid="pl-form-save"]');
      await saved(2, g2);
      assert.deepEqual((await calls('saveSettings')).at(-1), ['org.example.secret', { n: 7, mode: 'b' }, {}]);
      await until(() => !!document.querySelector('[data-testid="pl-clear-token"]'));
      await page.check('[data-testid="pl-clear-token"]');
      const g3 = await gen();
      await page.click('[data-testid="pl-form-save"]');
      await saved(3, g3);
      assert.deepEqual((await calls('saveSettings')).at(-1)[2], { token: null });
      // PL4 review N7: an optional host left empty, and a number emptied, save: both dropped (default, or no key)
      await until(() => !!document.querySelector('[data-testid="pl-field-mixer"]'));
      await page.fill('[data-testid="pl-field-n"]', '');
      const g4 = await gen();
      await page.click('[data-testid="pl-form-save"]');
      await saved(4, g4);
      assert.deepEqual((await calls('saveSettings')).at(-1)[2], {});
      assert.deepEqual(await ev(() => window.__pl.lastUnset), ['n', 'mixer']);
      assert.equal(await saves(), 4);
      await closeSettings();
    });

    await T('Plugins (SETTINGS2): the page follows live changes; a box you changed keeps what you typed (PANELS '
      + 'settings.set)', async () => {
      await show();
      await plPage('org.example.secret');
      await until(() => !!document.querySelector('[data-testid="pl-field-n"]'));
      await ev(() => {
        window.__pl.values['org.example.secret'] = { n: 4, mode: 'a' };
        window.__pl.change();
      });
      await until(() => document.querySelector('[data-testid="pl-field-n"]').value === '4');
      // the user changes Mode; a later change from elsewhere moves Count but leaves their Mode alone
      await page.selectOption('[data-testid="pl-field-mode"]', 'b');
      await ev(() => {
        window.__pl.values['org.example.secret'] = { n: 9, mode: 'a' };
        window.__pl.change();
      });
      await until(() => document.querySelector('[data-testid="pl-field-n"]').value === '9');
      assert.equal(await page.inputValue('[data-testid="pl-field-mode"]'), 'b', 'what the user picked stays');
      // its state follows too: a push that starts it shows on the page and in the list
      await ev(() => {
        window.__pl.list.find((p) => p.id === 'org.example.secret').state = 'running';
        window.__pl.change();
      });
      await until(() => document.querySelector('[data-testid="pl-page-state-org.example.secret"]')?.textContent
        === 'On');
      assert.equal(await page.getAttribute('[data-testid="pl-row-org.example.secret"]', 'data-state'), 'running');
      await ev(() => {
        const F = window.__pl;
        F.list.find((p) => p.id === 'org.example.secret').state = 'stopped';
        delete F.values['org.example.secret'];
        F.change();
      });
      await closeSettings();
    });

    await T('Plugins (REAL22): a redraw never takes a click or the focus (a plugin whose status keeps changing)',
      async () => {
      await show();
      await plPage('org.example.running');
      const stop = '[data-testid="pl-stop-org.example.running"]';
      const status = (text) => ev((t) => {
        window.__pl.list.find((p) => p.id === 'org.example.running').status = { state: 'ok', text: t };
        window.__pl.change();
      }, text);
      const light = (text) => until((t) => document.querySelector('[data-testid="pl-light-org.example.running"]')
        ?.textContent.includes(t), text);
      await page.focus(stop);
      await status('Retrying in 5 s');
      await light('Retrying in 5 s');
      assert.equal(await ev(() => document.activeElement?.dataset.testid), 'pl-stop-org.example.running');
      // a status that changes between the press and the release
      const stops = (await calls('stop')).length;
      const box = await page.locator(stop).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await status('Retrying in 4 s');
      await page.waitForTimeout(250);
      await page.mouse.up();
      await until(() => document.querySelector('[data-testid="pl-row-org.example.running"]')?.dataset.state
        === 'stopped');
      assert.equal((await calls('stop')).length, stops + 1, 'the click counted');
      // Stop's place has Run now, with the focus; pressing it with the keyboard runs it, and Stop has the focus
      await until(() => document.activeElement?.dataset.testid === 'pl-run-org.example.running');
      await page.keyboard.press('Enter');
      await until(() => document.activeElement?.dataset.testid === 'pl-stop-org.example.running');
      await status('Connected');
      await back();
      await closeSettings();
    });

    await T('Plugins (REAL22): where Tab skips buttons (WebKit on a Mac) it still never leaves Settings or its question',
      async () => {
      await show();
      await plPage('org.example.secret');
      await until(() => !!document.querySelector('[data-testid="pl-field-token"]'));
      const where = () => ev(() => (document.activeElement?.closest('[data-testid="pl-overlay"]') ? 'question'
        : document.activeElement?.closest('.st-dialog') ? 'settings' : document.activeElement?.className || 'body'));
      // as WebKit has it by default: no button takes a Tab
      const noButtons = () => ev(() => {
        for (const b of document.querySelectorAll('#view-settings button')) b.tabIndex = -1;
      });
      const seen = new Set();
      for (const key of ['Tab', 'Shift+Tab']) {
        await noButtons();
        await page.focus('[data-testid="pl-field-token"]');
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press(key);
          seen.add(await where());
        }
      }
      assert.deepEqual([...seen], ['settings']);
      await page.click('[data-testid="pl-remove-org.example.secret"]');
      await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
      await noButtons();
      const at = [];
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Tab');
        at.push(await ev(() => document.activeElement?.dataset.testid || document.activeElement?.tagName));
      }
      assert.deepEqual([...at].sort(), ['pl-overlay-close', 'pl-remove-cancel', 'pl-remove-confirm', at[0]].sort());
      assert.equal(await where(), 'question');
      await page.keyboard.press('Escape');
      await back();
      await closeSettings();
    });

    await T('Plugins: its page has the cleaned log and the grants, read-only', async () => {
      await show();
      await plPage('org.example.running');
      await until(() => !!document.querySelector('[data-testid="pl-log"]'));
      const lines = await page.$$eval('[data-testid="pl-log"] li', (l) => l.map((x) => x.textContent));
      assert.equal(lines.length, 2);
      assert.match(lines[0], /info.*connected to evil line two$/);
      assert.doesNotMatch(lines.join(''), /[‮‬\n]/);
      // Refresh reads it again
      const reads = (await calls('logs')).length;
      await page.click('[data-testid="pl-logs-refresh"]');
      await until((n) => window.__pl.calls.filter((c) => c[0] === 'logs').length > n, reads);
      // the grants: the sheet's own lines (shared/plugin-sheet.js permissionLines), read-only
      assert.deepEqual(await page.$$eval('[data-testid="pl-page-perms"] li', (l) => l.map((x) => x.textContent)),
        ['Show short messages in Rig (at most one every 10 seconds)']);
      assert.equal(await page.isHidden('[data-testid="pl-overlay"]'), true, 'no overlay: it is all on the page');
      // PL4 review N2: Disable keeps the approval, so the hint says Remove takes it back
      assert.equal(await page.textContent('[data-testid="pl-perm-hint"]'),
        'Disable stops it from running. To take these permissions back, remove the plugin.');
      await back();
      await plPage('org.example.stopped');
      await until(() => !!document.querySelector('[data-testid="pl-log-empty"]'));
      await closeSettings();
    });

    await T('Plugins (SETLIST): a `setlist` integration\'s permissions say it builds setlists and sets keys',
      async () => {
        await ev(() => {
          const p = window.__pl.list.find((x) => x.id === 'org.example.running');
          p.permissions = { ...p.permissions, setlist: true };
          window.__pl.change();
        });
        await show();
        await plPage('org.example.running');
        await until(() => !!document.querySelector('[data-testid="pl-page-perms"]'));
        const lines = await page.$$eval('[data-testid="pl-page-perms"] li', (l) => l.map((x) => x.textContent));
        assert.ok(lines.includes('Build setlists from your library and set those songs\' keys (never deletes songs '
          + 'or changes their sounds)'), lines.join(' | '));
        await back();
        await ev(() => {
          const p = window.__pl.list.find((x) => x.id === 'org.example.running');
          delete p.permissions.setlist;
          window.__pl.change();
        });
        await closeSettings();
      });

    await T('Plugins: Remove asks first and keeps content; a folder that failed to load can be removed too',
      async () => {
      await show();
      await plPage('org.example.disabled');
      await page.click('[data-testid="pl-remove-org.example.disabled"]');
      await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
      assert.match(await page.textContent('[data-testid="pl-remove-keeps"]'),
        /^Anything it added to My Samples, My Pads or your patch packs stays, and so do the songs it made/);
      await page.click('[data-testid="pl-remove-cancel"]');
      assert.deepEqual(await calls('remove'), [], 'Cancel removes nothing');
      await page.click('[data-testid="pl-remove-org.example.disabled"]');
      await page.click('[data-testid="pl-remove-confirm"]');
      await until(() => !document.querySelector('[data-testid="pl-row-org.example.disabled"]'));
      assert.equal(await status(), 'Removed Disabled One.');
      // SETTINGS2: its page went with it: back on the list
      assert.equal(await ev(() => window.__rig.views.settings.subpage), null);
      assert.equal(await page.isVisible('[data-testid="pl-list"]'), true);
      await page.click('[data-testid="pl-remove-org.example.broken"]');
      await page.click('[data-testid="pl-remove-confirm"]');
      await until(() => !document.querySelector('[data-testid="pl-row-org.example.broken"]'));
      assert.deepEqual(await calls('remove'), [['org.example.disabled'], ['org.example.broken']]);
      // Remove reaches the plugin host only: nothing of My Samples is listed or trashed from here
      assert.equal(await ev(() => typeof window.rig.trashUserSamples), 'undefined');
      await closeSettings();
    });

    await T('Plugins: live changes redraw; safe start says plugins were not started', async () => {
      await show();
      await ev(() => {
        window.__pl.list.find((p) => p.id === 'org.example.running').state = 'suspended';
        window.__pl.safeStart = true;
        window.__pl.change();
      });
      await until(() => document.querySelector('[data-testid="pl-row-org.example.running"]')?.dataset.state
        === 'suspended');
      await until(() => !document.querySelector('[data-testid="pl-safe-start"]').hidden);
      assert.match(await page.textContent('[data-testid="pl-safe-start"]'),
        /^Safe start: plugins were not started automatically this time/);
      await page.locator('[data-testid="settings-panel-plugins"]').screenshot({
        path: path.join(SHOTS, 'mac-plugins-safe-start.png') });
      await closeSettings();
    });
    await T('Plugins (SETTINGS2): a row opens its page; ‹ Plugins and Esc go back one level, the focus back on the '
      + 'row; the next Esc closes Settings', async () => {
      await show();
      await until(() => !!document.querySelector('[data-testid="pl-open-org.example.running"]'));
      await page.focus('[data-testid="pl-open-org.example.running"]');
      await page.keyboard.press('Enter');
      await until(() => document.querySelector('[data-testid="settings-subpage-plugins"]')?.dataset.sub
        === 'org.example.running');
      assert.equal(await page.textContent('[data-testid="settings-subpage-title"]'), 'Running One');
      assert.equal(await page.textContent('[data-testid="settings-subpage-back"]'), '‹ Plugins');
      assert.equal(await ev(() => document.activeElement?.dataset.testid), 'settings-subpage-back',
        'the focus goes to Back');
      assert.equal(await page.isVisible('[data-testid="pl-list"]'), false, 'the list makes way');
      assert.equal(await ev(() => document.documentElement.hasAttribute('data-settings-subpage')), true);
      assert.deepEqual(await ev(() => window.__rig.views.settings.subpage),
        { cat: 'plugins', key: 'org.example.running', dynamic: true });
      // its sections, in order
      assert.deepEqual(await ev(() => [...document.querySelectorAll('[data-testid="settings-subpage-plugins"] '
        + '.st-pl-sec')].filter((x) => !x.hidden).map((x) => x.dataset.testid)),
      ['pl-sec-status', 'pl-sec-permissions', 'pl-sec-log', 'pl-sec-manage']);
      await page.locator('[data-testid="settings-panel-plugins"]').screenshot({
        path: path.join(SHOTS, 'mac-plugins-page.png') });
      // Esc: back to the list, Settings stays open, the focus on the row it came from
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('[data-testid="settings-subpage-plugins"]'));
      assert.equal(await ev(() => window.__rig.views.settings.isOpen), true, 'Settings is still open');
      assert.equal(await ev(() => document.activeElement?.dataset.testid), 'pl-open-org.example.running');
      assert.equal(await ev(() => document.documentElement.hasAttribute('data-settings-subpage')), false);
      // ‹ Plugins does the same
      await plPage('org.example.stopped');
      await back();
      assert.equal(await ev(() => document.activeElement?.dataset.testid), 'pl-open-org.example.stopped');
      // Esc over the Remove confirmation closes that only; then Esc goes back; then Esc closes Settings
      const removes = (await calls('remove')).length;
      await plPage('org.example.stopped');
      await page.click('[data-testid="pl-remove-org.example.stopped"]');
      await until(() => !document.querySelector('[data-testid="pl-overlay"]').hidden);
      await page.keyboard.press('Escape');
      await until(() => document.querySelector('[data-testid="pl-overlay"]').hidden);
      assert.equal(await ev(() => window.__rig.views.settings.subpage?.key), 'org.example.stopped');
      await page.keyboard.press('Escape');
      await until(() => !window.__rig.views.settings.subpage);
      await page.keyboard.press('Escape');
      await until(() => !window.__rig.views.settings.isOpen);
      assert.equal((await calls('remove')).length, removes, 'nothing removed');
    });

    await T('Plugins (SETTINGS2): another category, or closing Settings, leaves the page; a deep link lands on it',
      async () => {
        await show();
        await plPage('org.example.running');
        await page.click('[data-testid="settings-tab-about"]');
        assert.equal(await ev(() => window.__rig.views.settings.subpage), null);
        await page.click('[data-testid="settings-tab-plugins"]');
        await until(() => !!document.querySelector('[data-testid="pl-list"]')?.offsetParent);
        await plPage('org.example.running');
        await closeSettings();
        assert.equal(await ev(() => document.documentElement.hasAttribute('data-settings-subpage')), false);
        // openSettings({section: 'plugins/<id>'}) and {section: 'plugins', page}
        await ev(() => window.__rig.ctx.openSettings({ section: 'plugins/org.example.crashed' }));
        await until(() => window.__rig.views.settings.subpage?.key === 'org.example.crashed'
          && !!document.querySelector('[data-testid="pl-page-state-org.example.crashed"]'));
        assert.equal(await page.textContent('[data-testid="settings-subpage-title"]'), 'Crashed One');
        await ev(() => window.__rig.ctx.openSettings({ section: 'plugins', page: 'org.example.stopped' }));
        await until(() => window.__rig.views.settings.subpage?.key === 'org.example.stopped');
        // an id that isn't installed: the list
        await closeSettings();
        await ev(() => window.__rig.ctx.openSettings({ section: 'plugins/org.example.nope' }));
        await until(() => window.__rig.views.settings.category === 'plugins');
        await page.waitForTimeout(200);
        assert.equal(await ev(() => window.__rig.views.settings.subpage), null);
        await closeSettings();
      });

    await T('Plugins (SETTINGS2): the row switch turns a plugin off and on (no sheet when nothing is new)',
      async () => {
      await show();
      const sw = '[data-testid="pl-switch-org.example.stopped"]';
      await until((q) => !!document.querySelector(q), sw);
      assert.equal(await page.getAttribute(sw, 'aria-pressed'), 'true');
      const before = (await calls('setEnabled')).length;
      await page.click(sw);
      await until(() => document.querySelector('[data-testid="pl-row-org.example.stopped"]')?.dataset.state
        === 'disabled');
      assert.equal(await page.getAttribute(sw, 'aria-pressed'), 'false');
      assert.equal(await ev(() => document.activeElement?.dataset.testid), 'pl-switch-org.example.stopped',
        'the focus stays on the switch through the redraw');
      await page.click(sw);
      await until(() => document.querySelector('[data-testid="pl-row-org.example.stopped"]')?.dataset.state
        === 'running'); // REAL22: turning an integration on starts it
      assert.equal(await page.isHidden('[data-testid="pl-overlay"]'), true, 'no sheet');
      assert.deepEqual((await calls('setEnabled')).slice(before),
        [['org.example.stopped', false], ['org.example.stopped', true]]);
      await ev(() => { // stopped again, as the next tests expect it
        window.__pl.list.find((p) => p.id === 'org.example.stopped').state = 'stopped';
        window.__pl.change();
      });
      await closeSettings();
    });

    await T('Plugins (SETTINGS2): the category summary; the search finds a plugin by its name', async () => {
      await show();
      await until(() => /installed/.test(document.querySelector('[data-testid="settings-sum-plugins"]')
        ?.textContent || ''));
      assert.match(await page.textContent('[data-testid="settings-sum-plugins"]'), /^\d+ installed · \d+ on/);
      const n = await ev(() => window.__rig.views.settings.v6.search('Crashed One'));
      assert.ok(n >= 1, `hits: ${n}`);
      assert.equal(await ev(() => window.__rig.views.settings.v6.hits[0].el.dataset.testid),
        'pl-row-org.example.crashed');
      // a search leaves a plugin's page (its own content is the list)
      await ev(() => window.__rig.views.settings.v6.search(''));
      await plPage('org.example.running');
      await ev(() => window.__rig.views.settings.v6.search('Stopped One'));
      assert.equal(await ev(() => window.__rig.views.settings.subpage), null);
      await ev(() => window.__rig.views.settings.v6.search(''));
      await closeSettings();
    });

    await T('Plugins (PL7): the connection line, an export learned to a key fires it, Pause all stops integrations',
      async () => {
        const id = 'org.example.stopped';
        await show();
        await ev((i) => {
          const p = window.__pl.list.find((x) => x.id === i);
          const ex = [{ name: 'next', label: 'Follow: Next' }, { name: 'bad name', label: 'skipped' }];
          p.permissions = { ...p.permissions, exports: ex };
          p.approved = { ...p.approved, exports: ex };
          p.state = 'running';
          p.net = { open: 1, connecting: 1, lastAddress: '192.168.1.20', lastError: 'net.ws.open: the host ‮x' };
          window.__pl.change();
        }, id);
        await until((i) => document.querySelector(`[data-testid="pl-row-${i}"]`)?.dataset.state === 'running', id);
        await plPage(id);
        await until((i) => !!document.querySelector(`[data-testid="pl-net-${i}"]`), id);
        const net = await page.textContent(`[data-testid="pl-net-${id}"]`);
        assert.match(net, /^Connections: 1 open · 1 connecting · last reached 192\.168\.1\.20 · last refused: /);
        assert.doesNotMatch(net, /\u202e/u, 'cleaned');
        const rows = await ev((i) => [...document.querySelectorAll(`[data-testid="pl-exports-${i}"] [data-control]`)]
          .map((e) => e.dataset.control), id);
        assert.deepEqual(rows, [`plugin:${id}:next`], 'only a valid export name has a row');
        assert.equal(await page.textContent(`[data-testid="pl-map-${id}-next"]`), '—');
        // Learn, then a key: the mapping is stored as a button on plugin:<id>:next
        await page.click(`[data-testid="pl-learn-${id}-next"]`);
        await until((i) => /Press a pedal/.test(document.querySelector(`[data-testid="pl-map-${i}-next"]`)
          .textContent), id);
        await ev(() => window.__rig.midi._inject([0x90, 61, 100]));
        await until((i) => !!(window.__rig.store.get().settings.midiLearn || {})[`plugin:${i}:next`], id);
        assert.deepEqual(await ev((i) => window.__rig.store.get().settings.midiLearn[`plugin:${i}:next`], id),
          { note: 61, channel: 0 });
        await until((i) => /Note/.test(document.querySelector(`[data-testid="pl-map-${i}-next"]`).textContent), id);
        // the key now fires the export once per press (a release fires nothing), while the host lists it
        await ev((i) => { window.__pl.live = [`plugin:${i}:next`]; }, id);
        // pl7-skeptic S1: the Learn table lists the mapping (named raw), with Remove
        assert.equal(await ev((i) => document.querySelector(`tr[data-control="plugin:${i}:next"] th`)?.textContent, id),
          `Plugin ${id}: next`);
        assert.deepEqual(await ev((i) => [...document.querySelectorAll(`tr[data-control="plugin:${i}:next"] button`)]
          .map((b) => b.textContent), id), ['Learn', 'Remove'], 'R2-4: with rig.plugins, the row can learn too');
        await ev(() => {
          window.__rig.midi._inject([0x90, 61, 100]);
          window.__rig.midi._inject([0x80, 61, 0]);
          window.__rig.midi._inject([0x90, 61, 90]);
        });
        await until(() => window.__pl.calls.filter((c) => c[0] === 'invoke').length >= 2);
        await page.waitForTimeout(100);
        assert.deepEqual(await calls('invoke'), [[id, 'next'], [id, 'next']]);
        // LAST28: an update gives it another label: the key stays; one without it: its page says so, with Clear
        const exportsNow = (ex) => ev(([i, list]) => {
          const p = window.__pl.list.find((x) => x.id === i);
          p.permissions = { ...p.permissions, exports: list };
          p.approved = { ...p.approved, exports: list };
          window.__pl.change();
        }, [id, ex]);
        const row = (re) => until(([i, s]) => new RegExp(s).test(document.querySelector(`[data-control="plugin:${i}:next"].st-pl-export`)
          ?.textContent || ''), [id, re]);
        await exportsNow([{ name: 'next', label: 'Next mood' }]);
        await row('^Next moodNote ');
        await exportsNow([]);
        await row('^next: this version doesn’t have itNote .*Clear$');
        await exportsNow([{ name: 'next', label: 'Next mood' }]);
        await row('^Next moodNote ');
        // Clear removes the mapping
        await page.click(`[data-testid="pl-unlearn-${id}-next"]`);
        await until((i) => !(window.__rig.store.get().settings.midiLearn || {})[`plugin:${i}:next`], id);
        // pl7-skeptic S2: a learn that takes another button's key says which
        await ev(() => window.__rig.store.setMidiLearn('nextSong', { note: 63, channel: null }));
        await page.click(`[data-testid="pl-learn-${id}-next"]`);
        await ev(() => window.__rig.midi._inject([0x90, 63, 100]));
        await until(() => /\(it was Next song\)/.test(document.querySelector('[data-testid="pl-status"]').textContent));
        await page.click(`[data-testid="pl-unlearn-${id}-next"]`);
        // pl7-skeptic S3: closing Settings ends a pending Learn: the next key is not taken
        await page.click(`[data-testid="pl-learn-${id}-next"]`);
        await until(() => window.__rig.midi.learning !== null);
        await closeSettings();
        assert.equal(await ev(() => window.__rig.midi.learning), null, 'the learn was cancelled');
        await ev(() => window.__rig.midi._inject([0x90, 64, 100]));
        assert.equal(await ev((i) => (window.__rig.store.get().settings.midiLearn || {})[`plugin:${i}:next`], id),
          undefined);
        await show();
        await plPage(id);
        // pl7-skeptic N5: no export rows for a disabled plugin (the host fires nothing for it)
        await ev((i) => {
          window.__pl.list.find((x) => x.id === i).enabled = false;
          window.__pl.change();
        }, id);
        await until((i) => !document.querySelector(`[data-testid="pl-exports-${i}"]`), id);
        await ev((i) => {
          window.__pl.list.find((x) => x.id === i).enabled = true;
          window.__pl.change();
        }, id);
        await until((i) => !!document.querySelector(`[data-testid="pl-exports-${i}"]`), id);
        // Pause all: the running integration stops; Run is off until Resume
        await back();
        assert.equal(await page.isHidden('[data-testid="pl-paused"]'), true);
        await page.click('[data-testid="pl-pause"]');
        await until(() => !document.querySelector('[data-testid="pl-paused"]').hidden);
        assert.deepEqual(await calls('pauseAll'), [[true]]);
        assert.equal(await rowState(id), 'stopped');
        assert.equal(await page.textContent('[data-testid="pl-pause"]'), 'Resume plugins');
        await page.locator('[data-testid="settings-panel-plugins"]').screenshot({
          path: path.join(SHOTS, 'mac-plugins-paused.png') });
        await plPage(id);
        assert.equal(await page.isDisabled(`[data-testid="pl-run-${id}"]`), true, 'Run waits for Resume');
        await back();
        await page.click('[data-testid="pl-pause"]');
        await until(() => document.querySelector('[data-testid="pl-paused"]').hidden);
        assert.deepEqual(await calls('pauseAll'), [[true], [false]]);
        await plPage(id);
        assert.equal(await page.isDisabled(`[data-testid="pl-run-${id}"]`), false);
        await closeSettings();
      });
    await on.context.close();
  } finally {
    await T('Plugins (PLAYNOTES): a `play` integration has "Keep playing quietly while I play", off by default',
      async () => {
        const { context, page, ev, until, show, calls, plPage } = await open({ plugins: FAKE_PLUGINS });
        try {
          const id = 'org.example.stopped';
          await show();
          await until((i) => !!document.querySelector(`[data-testid="pl-row-${i}"]`), id);
          await plPage(id); // SETTINGS2: on its page, under Permissions
          assert.equal(await ev((i) => !!document.querySelector(`[data-testid="pl-under-${i}"]`), id), false,
            'no play permission: no row');
          await ev((i) => {
            const p = window.__pl.list.find((x) => x.id === i);
            p.permissions = { ...p.permissions, play: true };
            window.__pl.change();
          }, id);
          await page.waitForTimeout(150);
          assert.equal(await ev((i) => !!document.querySelector(`[data-testid="pl-under-${i}"]`), id), false,
            'asked for but not approved yet: no row');
          await ev((i) => {
            const p = window.__pl.list.find((x) => x.id === i);
            p.approved = { ...p.approved, play: true };
            window.__pl.change();
          }, id);
          await until((i) => !!document.querySelector(`[data-testid="pl-under-${i}"]`), id);
          assert.equal(await page.isChecked(`[data-testid="pl-under-${id}"]`), false, 'off by default');
          assert.equal(await page.textContent(`label[for="st-pl-under-${id}"]`), 'Keep playing quietly while I play');
          await page.click(`[data-testid="pl-under-${id}"]`);
          await until(() => /keeps playing quietly while you play/.test(document.querySelector(
            '[data-testid="pl-status"]').textContent));
          assert.deepEqual(await calls('setPlayUnder'), [[id, true]]);
          await until((i) => document.querySelector(`[data-testid="pl-under-${i}"]`)?.checked === true, id);
          await page.click(`[data-testid="pl-under-${id}"]`);
          await until(() => /stops when you play/.test(document.querySelector('[data-testid="pl-status"]')
            .textContent));
          assert.deepEqual(await calls('setPlayUnder'), [[id, true], [id, false]]);
        } finally {
          await context.close();
        }
      });
    await T('Plugins (AFTERGLOW): while a plugin hears the player\'s notes, its row and its page say so', async () => {
      const { context, page, ev, until, show, plPage } = await open({ plugins: FAKE_PLUGINS });
      try {
        const id = 'org.example.stopped';
        const said = (key) => ev((s) => document.querySelector(s)?.textContent ?? null, `[data-testid="pl-${key}-${id}"]`);
        const set = (p) => ev(({ i, q }) => {
          Object.assign(window.__pl.list.find((x) => x.id === i), q);
          window.__pl.change();
        }, { i: id, q: p });
        await show();
        await until((i) => !!document.querySelector(`[data-testid="pl-row-${i}"]`), id);
        await set({ permissions: { keys: true }, approved: { keys: true }, enabled: true, state: 'running', hearing: false });
        await until((i) => document.querySelector(`[data-testid="pl-row-${i}"]`)?.dataset.state === 'running', id);
        assert.equal(await said('hears'), null, 'it may, but it doesn\'t now');
        await set({ hearing: true });
        await until((i) => !!document.querySelector(`[data-testid="pl-hears-${i}"]`), id);
        assert.equal(await said('hears'), 'Hears your notes');
        assert.match(await page.getAttribute(`[data-testid="pl-open-${id}"]`, 'aria-label'), /Hears your notes/);
        await plPage(id);
        assert.equal(await said('page-hears'), 'Hears your notes');
        await set({ hearing: false });
        await until((i) => !document.querySelector(`[data-testid="pl-page-hears-${i}"]`), id);
      } finally {
        await context.close();
      }
    });
    await T('Plugins (WINDOW): Open window on a running `window` plugin\'s page, and only there', async () => {
      const { context, page, ev, until, show, calls, plPage } = await open({ plugins: FAKE_PLUGINS });
      try {
        const id = 'org.example.stopped';
        const has = () => ev((i) => !!document.querySelector(`[data-testid="pl-window-${i}"]`), id);
        const set = (p) => ev(({ i, q }) => {
          Object.assign(window.__pl.list.find((x) => x.id === i), q);
          window.__pl.change();
        }, { i: id, q: p });
        await show();
        await until((i) => !!document.querySelector(`[data-testid="pl-row-${i}"]`), id);
        await plPage(id);
        await set({ permissions: { window: true }, approved: { window: true }, enabled: true, state: 'stopped' });
        await page.waitForTimeout(150);
        assert.equal(await has(), false, 'not running: no button');
        await set({ state: 'running' });
        await until((i) => !!document.querySelector(`[data-testid="pl-window-${i}"]`), id);
        assert.equal(await page.textContent(`[data-testid="pl-window-${id}"]`), 'Open window');
        await page.click(`[data-testid="pl-window-${id}"]`);
        await until(() => /window is open/.test(document.querySelector('[data-testid="pl-status"]').textContent));
        assert.deepEqual(await calls('openWindow'), [[id]]);
        await ev(() => { window.__pl.windowError = 'the plugin isn\'t running'; });
        await page.click(`[data-testid="pl-window-${id}"]`);
        await until(() => /did not open: the plugin isn/.test(document.querySelector('[data-testid="pl-status"]')
          .textContent));
        await set({ permissions: {}, approved: {} });
        await until((i) => !document.querySelector(`[data-testid="pl-window-${i}"]`), id);
      } finally {
        await context.close();
      }
    });
    await T('Plugins (SOUNDS): its recordings with their credits, the user\'s own, Add sounds…, Remove, and plain words',
      async () => {
        const { context, page, ev, until, show, calls, plPage } = await open({ plugins: FAKE_PLUGINS });
        const tid = (t) => `[data-testid="${t}"]`;
        try {
          const id = 'org.example.stopped';
          const status = () => page.textContent(tid('pl-status'));
          await show();
          await until((i) => !!document.querySelector(`[data-testid="pl-row-${i}"]`), id);
          await plPage(id);
          await page.waitForTimeout(120);
          assert.equal(await page.isVisible(tid('pl-sec-sounds')), false, 'no section without the permission');
          await ev((i) => {
            const F = window.__pl;
            F.sounds = { [i]: [
              { id: 'rain', label: 'Rain <b>', user: false, loop: true, duration: 134.2, bytes: 3.1e6, playing: true,
                credit: 'A. Person, CC BY 4.0' },
              { id: 'thunder', label: 'Thunder', user: false, duration: 6.25, bytes: 4e5, missing: true }] };
            Object.assign(F.list.find((x) => x.id === i), { permissions: { sounds: true }, approved: { sounds: true } });
            F.change();
          }, id);
          await until(() => !!document.querySelector('[data-testid="pl-sound-rain"]'));
          const rain = await page.textContent(tid('pl-sound-rain'));
          assert.match(rain, /Rain <b>2:14 min · 3 MB · playing nowA\. Person, CC BY 4\.0/);
          assert.match(await page.textContent(tid('pl-sound-thunder')), /Its file is gone\. Install the plugin again\./);
          assert.equal(await page.isVisible(tid('pl-sound-remove-rain')), false, 'its own can\'t be removed');
          assert.ok(await page.isVisible(tid(`pl-under-${id}`)), '“Keep playing quietly while I play” holds for sounds');
          // D95: 320 recordings are one line until it is opened, and stay open through a redraw; a missing one shows at once
          const few = await ev((i) => window.__pl.sounds[i], id);
          await ev(([i, s]) => {
            window.__pl.sounds[i] = [...s, ...Array.from({ length: 318 }, (_, n) => ({ id: `m${n}`, label: `Metro ${n}`,
              user: false, duration: 15, bytes: 1.5e5, credit: 'A. Person, CC0' }))];
            window.__pl.change();
          }, [id, few]);
          await until(() => !!document.querySelector('[data-testid="pl-sounds-fold"]'));
          const rows = () => page.locator('.st-pl-sound').count();
          assert.equal(await page.textContent('[data-testid="pl-sounds-fold"] summary'),
            '320 recordings of its own, 51 MB: what they are, and who made them');
          assert.deepEqual([await rows(), await page.isVisible(tid('pl-sound-thunder'))], [1, true]);
          await page.click('[data-testid="pl-sounds-fold"] summary');
          await until(() => document.querySelectorAll('.st-pl-sound').length === 320);
          assert.match(await page.textContent(tid('pl-sound-m317')), /A\. Person, CC0/);
          await ev((i) => { window.__pl.sounds[i][5].playing = true; window.__pl.change(); }, id);
          await until(() => /playing now/.test(document.querySelector('[data-testid="pl-sound-m3"]')?.textContent || ''));
          await ev(([i, s]) => { window.__pl.sounds[i] = s; window.__pl.change(); }, [id, few]);
          await until(() => !document.querySelector('[data-testid="pl-sounds-fold"]'));
          assert.equal(await rows(), 2);
          // cancelled: nothing said, nothing changed
          await page.click(tid(`pl-sounds-add-${id}`));
          await until((i) => !document.querySelector(`[data-testid="pl-sounds-add-${i}"]`).disabled, id);
          assert.equal((await status()).trim(), '');
          await ev(() => {
            window.__pl.pick = { add: [{ id: 'u-1', label: 'Sea at Night', user: true, loop: true, duration: 42, bytes: 7.4e6 }],
              failed: [{ name: 'song.m4p', why: 'it is copy-protected (DRM), so other apps can’t play it' }] };
          });
          await page.click(tid(`pl-sounds-add-${id}`));
          await until(() => !!document.querySelector('[data-testid="pl-sound-u-1"]'));
          assert.equal(await status(), 'Added 1 sound. “song.m4p” was not added: it is copy-protected (DRM), so other apps '
            + 'can’t play it.');
          assert.match(await page.textContent(tid('pl-sounds-used')), /^24 MB of 1\.1 GB\./);
          const box = await page.locator(tid('pl-sound-remove-u-1')).boundingBox();
          assert.ok(box.height >= 28, `Remove is ${box.height} px high`);
          assert.ok(await ev(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
          await page.click(tid('pl-sound-remove-u-1'));
          await until(() => !document.querySelector('[data-testid="pl-sound-u-1"]'));
          assert.equal(await status(), 'Removed “Sea at Night”.');
          assert.deepEqual(await calls('removeSound'), [[id, 'u-1']]);
          // SOUNDFOLDER (D117): not offered by an app that can't; chosen, its sounds have no Remove; what is refused is said
          const fol = tid(`pl-sounds-folder-${id}`);
          assert.equal(await page.locator(fol).count(), 0);
          await ev((i) => {
            const F = window.__pl;
            F.folder = null;
            F.nextFolder = { name: 'Sea <b>', there: true, ids: ['u-2'], failed: [{ name: 'x.m4p', why: 'it is damaged' }] };
            F.sounds[i].push({ id: 'u-2', label: 'Gulls', user: true, duration: 4, bytes: 1e5 },
              { id: 'u-3', label: 'By hand', user: true, duration: 4, bytes: 1e5 });
            F.change();
          }, id);
          await page.click(fol);
          await until((i) => !!document.querySelector(`[data-testid="pl-sfolder-${i}"]`), id);
          assert.equal(await page.locator(fol).count(), 0, 'one folder');
          assert.match(await page.textContent(tid(`pl-sfolder-${id}`)), /Follows the folder “Sea <b>”.*“x\.m4p” was not added: it is damaged\./);
          assert.match(await page.textContent(tid('pl-sound-u-2')), /from your folder/);
          assert.deepEqual([await page.locator(tid('pl-sound-remove-u-2')).count(), await page.locator(tid('pl-sound-remove-u-3')).count()], [0, 1]);
          if (process.env.SOUNDS_SHOTS) {
            await page.locator(tid('pl-sec-sounds')).screenshot({ path: path.join(process.env.SOUNDS_SHOTS, 'folder.png') });
          }
          await ev(() => { window.__pl.folder = { ...window.__pl.folder, there: false }; window.__pl.change(); });
          await until((i) => /isn’t there/.test(document.querySelector(`[data-testid="pl-sfolder-${i}"]`).textContent), id);
          await page.click(tid(`pl-sfolder-leave-${id}`));
          await until((i) => !document.querySelector(`[data-testid="pl-sfolder-${i}"]`), id);
          assert.deepEqual(await calls('soundFolder'), [[id, 'choose'], [id, 'leave']]);
          assert.equal(await page.locator(tid('pl-sound-remove-u-2')).count(), 1, 'its sounds stay, and can be removed');
          if (process.env.SOUNDS_SHOTS) {
            await page.locator(tid('pl-sec-sounds')).screenshot({ path: path.join(process.env.SOUNDS_SHOTS, 'sounds.png') });
          }
        } finally {
          await context.close();
        }
      });
    await T('Plugins (SONGMAKE): the songs a plugin made, which the user changed, Remove with Undo, and Perform Lock',
      async () => {
        const { context, page, ev, until, show, plPage } = await open({ plugins: FAKE_PLUGINS });
        const tid = (t) => `[data-testid="${t}"]`;
        try {
          const id = 'org.example.stopped';
          await show();
          await until((i) => !!document.querySelector(`[data-testid="pl-row-${i}"]`), id);
          await plPage(id);
          await page.waitForTimeout(120);
          assert.equal(await page.isVisible(tid('pl-sec-songs')), false, 'no section without the permission');
          await ev((i) => {
            const F = window.__pl;
            Object.assign(F.list.find((x) => x.id === i), { permissions: { songs: true }, approved: { songs: true } });
            F.change();
          }, id);
          await until(() => /has no songs/.test(document.querySelector('[data-testid="pl-songs-hint"]')?.textContent));
          const lines = await page.textContent(tid('pl-page-perms'));
          assert.match(lines, /Add its own songs to your library \(never changes yours\)See which instruments you have/);
          // made by the plugin while its page is open, as Swift has the page make them
          // (held on window: Chromium may collect an awaited import's promise, which reads as a navigation)
          await ev((i) => { window.__made = (async () => {
            const m = await import('/app/js/plugin-songs.js');
            const { store } = window.__rig;
            const ps = m.createPluginSongs({ store, instruments: () => [{ ref: { type: 'synth', id: 'warm-pad' },
              name: 'Warm Pad', group: 'Synth Pads', params: [] }] });
            const out = [];
            for (const name of ['Cavern <b>', 'Harbour']) {
              const r = await ps.call({ plugin: i, name: 'Stopped One' }, { op: 'make', args: { name,
                song: { places: [{ instrument: [{ kind: 'pad' }] }] } } });
              out.push(r.ret.id);
            }
            store.set(`songs.${out[0]}.patch.slots.0.gain`, 0.3);
            store.addSetlist('Sunday', [out[0]]);
            return out;
          })().then((x) => { window.__madeIds = x; }); }, id);
          await until(() => !!window.__madeIds);
          const [a, b] = await ev(() => window.__madeIds);
          await until((x) => !!document.querySelector(`[data-testid="pl-song-${x}"]`), b);
          await until((x) => /changed by you · in 1 setlist/.test(
            document.querySelector(`[data-testid="pl-song-${x}"]`).textContent), a);
          assert.match(await page.textContent(tid(`pl-song-${a}`)), /^Cavern <b>changed by you · in 1 setlistRemove$/);
          assert.match(await page.textContent(tid(`pl-song-${b}`)), /^HarbourRemove$/);
          if (process.env.SONGS_SHOTS) {
            await page.locator(tid('pl-sec-songs')).screenshot({ path: path.join(process.env.SONGS_SHOTS, 'songs.png') });
          }
          const lib = () => ev(() => {
            const { songs, songOrder, setlists } = window.__rig.store.get();
            return Object.keys(songs).sort().map((k) => JSON.stringify(songs[k])).concat(songOrder,
              JSON.stringify(setlists));
          });
          const before = await lib();
          await page.click(tid(`pl-song-remove-${a}`));
          await until((x) => !document.querySelector(`[data-testid="pl-song-${x}"]`), a);
          assert.equal(await page.textContent(tid('pl-page-status')), 'Removed “Cavern <b>”.');
          assert.equal(await ev((x) => x in window.__rig.store.get().songs, a), false);
          assert.equal(await ev(() => window.__rig.toasts.at(-1).msg), 'Removed “Cavern <b>” from your library');
          await ev(() => window.__rig.toasts.at(-1).opts.action.run());
          await until((x) => !!document.querySelector(`[data-testid="pl-song-${x}"]`), a);
          assert.deepEqual(await lib(), before, 'Undo: its place, its setlist, the change the user made');
          await ev(() => window.__rig.store.set('settings.performLock', true));
          await page.click(tid(`pl-song-remove-${b}`)).catch(() => {});
          assert.deepEqual(await lib(), before, 'nothing goes under Perform Lock');
        } finally {
          await context.close();
        }
      });
    await T('Plugins (SETTINGS2): the summary shows before Plugins was opened; the module still loads only then',
      async () => {
        const { context, page, requests, ev, until, show, calls } = await open({ plugins: FAKE_PLUGINS });
        try {
          await show('about');
          await until(() => /installed/.test(document.querySelector('[data-testid="settings-sum-plugins"]')
            ?.textContent || ''));
          assert.match(await page.textContent('[data-testid="settings-sum-plugins"]'), /^\d+ installed · \d+ on/);
          assert.ok(!requests.some((u) => /settings-plugins/.test(u)), 'the module is not loaded for the summary');
          assert.ok((await calls('list')).length >= 1);
          assert.notEqual(await ev(() => window.__pl.watching), true, 'nothing watched for the summary');
        } finally {
          await context.close();
        }
      });

    await T('Plugins (SETTINGS2 / PANELS seam): a `panel` plugin\'s page shows or hides its tab in Perform\'s sidebar',
      async () => {
        const { context, page, ev, until, show, plPage } = await open({ plugins: FAKE_PLUGINS });
        try {
          const id = 'org.example.running';
          // the fixture has no Perform: a stand-in for the sidebar's layout (ctx.pluginSidebarTab, read when the
          // Plugins module loads)
          await ev(() => {
            window.__tabs = { has: new Set(['plugin:org.example.running']), hidden: new Set(), sets: [] };
            window.__rig.ctx.pluginSidebarTab = {
              has: (m) => window.__tabs.has.has(m),
              shown: (m) => !window.__tabs.hidden.has(m),
              set: (m, on) => {
                window.__tabs.sets.push([m, on]);
                if (on) window.__tabs.hidden.delete(m);
                else window.__tabs.hidden.add(m);
              },
            };
          });
          await show();
          await until((i) => !!document.querySelector(`[data-testid="pl-row-${i}"]`), id);
          await plPage(id);
          assert.equal(await ev((i) => !!document.querySelector(`[data-testid="pl-tab-${i}"]`), id), false,
            'no `panel` permission: no row');
          assert.equal(await ev(() => document.querySelector('[data-testid="pl-sec-sidebar"]').hidden), true);
          await ev((i) => {
            const p = window.__pl.list.find((x) => x.id === i);
            p.permissions = { ...p.permissions, panel: true };
            p.approved = { ...p.approved, panel: true };
            window.__pl.change();
          }, id);
          await until((i) => !!document.querySelector(`[data-testid="pl-tab-${i}"]`), id);
          const tab = `[data-testid="pl-tab-${id}"]`;
          assert.equal(await page.getAttribute(tab, 'aria-pressed'), 'true');
          assert.equal(await page.textContent(tab), 'Shown');
          await page.click(tab);
          await until((t) => document.querySelector(t)?.getAttribute('aria-pressed') === 'false', tab);
          assert.equal(await page.textContent(tab), 'Hidden');
          assert.deepEqual(await ev(() => window.__tabs.sets), [[`plugin:${id}`, false]]);
          // the sidebar doesn't have its tab (the plugin is off): a line instead of the switch
          await ev(() => window.__tabs.has.clear());
          await ev(() => window.__pl.change());
          await until((i) => !!document.querySelector(`[data-testid="pl-tab-later-${i}"]`), id);
        } finally {
          await context.close();
        }
      });
    await T('Plugins: zero console.error', async () => {
      assert.deepEqual(errors, []);
    });
    await server.close();
  }
}
