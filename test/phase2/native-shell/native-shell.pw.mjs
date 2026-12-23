// Lane N0, in the real 2.0 app (app/index.html, headless Chromium) as the native shell runs it: the bridge engine over
// MockNative (?engine=bridge-mock, main.js served with the engine import swapped, as RigSchemeHandler does), Web MIDI
// removed (WKWebView has none), and window.rig from the REAL app/js/native-shell files, injected at document start
// the way RigShellScripts does (test/unit/native-shell/fake-shell.mjs), over a fake webkit.messageHandlers.rigShell.
// Checks: the flags and the merged __rigShell after boot; Settings without Chrome wording (About, Library & Backup,
// the Menu-bar section and the mini-panel button: LaneR O1), a Mac category once a Mac-only feature exists (the remote
// lane's Settings › Mac › Remote, D45, is the first), Back
// up now through the shell, the v6 summaries; iPad wording; the shell's files are never requested; zero
// console.error, no HTTP >= 400. Chrome (no window.rig) keeps its copy.
// Lane N2: Settings › My Samples with the shell's members: the folder from getInfo, Open folder and Rescan through
// the shell (no /api/user-samples route request), the GarageBand guide through rig.openDoc, Open backups folder;
// revealFile on the Mac only.
// Lane N3 (B2, n0-skeptic O1): every export goes through rig.saveText (or the <a download> listener), never a
// download or a page load, and a recording running meanwhile is not stopped; Import… reads a picked file; Chrome
// still downloads.
// Lane N8: Settings › Mac › Menu bar › Global shortcuts over the real 60-hotkeys.js and a fake RigHotkeys swap: Mac
// symbols for platform 'macos' (n0-skeptic O2), a taken row, a press from Swift stepping the setlist, Test, the
// pause while recording, off.
// Lane N6b: Settings › My Samples › Import from GarageBand / Logic over the real 80-importer.js and the REAL importer
// page (app/exs-host.html in a second page, over test/unit/native-exs's fake Swift bridge on a synthetic library),
// Node relaying between the two as RigImporter does: scan, Import, per-instrument progress, the automatic Rescan
// (rig.rescanUserSamples), the packs on disk.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { ROOT, documentStartScript } from '../../unit/native-shell/fake-shell.mjs';
import { buildLibrary } from '../../unit/exs/fake-library.mjs';
import { startExsServer, openImporterPage } from '../../unit/native-exs/page-harness.mjs';

const APP = path.join(ROOT, 'app');
const require = createRequire(import.meta.url);
const { createServer } = require(path.join(ROOT, 'server.js'));
const API = fs.readFileSync(path.join(ROOT, 'native/contract/engine-api.json'));
const NEEDLE = "import { AudioEngine } from './engine/index.js';";

const INFO = {
  version: '2.0.0', build: '7', shell: 'native', port: 0, portChanged: false, otherLibrary: null, padsRoot: null,
  userSamplesDir: null, userSampleRoots: [], recordingsDir: '/Users/ryan/Music/Worship Rig',
  backupsDir: '/Users/ryan/Library/Application Support/Worship Rig Native/backups',
  licenses: ['LICENSE', 'LICENSES.md', 'native/core/third_party/chromium/LICENSE'], // LIC-F1 (RigInfo.licenseFiles)
};

let server;
let browser;
let origin;
before(async () => {
  server = createServer({ appDir: APP, port: 0 });
  const info = await server.listen();
  origin = `http://127.0.0.1:${info.port}`;
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** The fake rigShell handler (page side): records calls; getInfo / backupNow / latestBackup as RigInfo / RigLibrary. */
function fakeShell(info) {
  window.__shell = { calls: [], backups: [], saves: [], opened: [], rescans: 0, mb: [], panelSent: [],
    hk: { swaps: [], held: [], doc: null, taken: ['Control+Alt+Command+P'] },
    menuBar: { on: false, popoverOpen: false, loginItem: true, windowVisible: true, tray: false },
    remote: { on: false, port: 0, code: '123456', paired: 0, pausedSec: 0, addresses: [], url: null, pairUrl: null,
      qr: null } };
  const handlers = {
    getInfo: () => info,
    backupNow: (b) => {
      window.__shell.backups.push(b);
      return { path: `${info.backupsDir}/rig-20261127-120000.json` };
    },
    latestBackup: () => ({ error: 'no backup found' }),
    // PANELS (2.2): RigPluginPanels.swift: the tabs and running panels (window.__shell.panels; none by default), and
    // what the page sends back (window.__shell.panelSent)
    pluginPanels: () => window.__shell.panels || { panels: [], items: {} },
    pluginPanelInput: (b) => (window.__shell.panelSent.push(['input', b.id, b.item, b.value]), null),
    pluginPanelShown: (b) => (window.__shell.panelSent.push(['shown', b.id, b.shown]), null),
    // SOUNDS (2.3): RigPluginSounds.swift's end of the page's sound events
    pluginSoundEvent: (b) => (window.__shell.panelSent.push(['sound', b.id, b.session, b.name, b.data.reason]), null),
    pluginPanelStart: (b) => (window.__shell.panelSent.push(['start', b.id]), true),
    // remote lane (D45): RigBus (the command bus + the browser remote), as rig_remote_info_json answers
    busPublish: (b) => {
      window.__shell.states = (window.__shell.states || 0) + 1;
      return JSON.parse(b.json).v === 1 ? { ok: true } : { error: 'v must be 1' };
    },
    remoteInfo: () => window.__shell.remote,
    remoteSetEnabled: (b) => {
      const r = window.__shell.remote;
      Object.assign(r, b.on ? { on: true, port: 8450, pairingSec: 300, url: 'http://192.168.1.20:8450/',
        pairUrl: `http://192.168.1.20:8450/#p=${r.code}`, qr: { size: 21, modules: '1'.repeat(7) + '0'.repeat(434) },
        addresses: [{ name: 'en0', ip: '192.168.1.20' }] } : { on: false, port: 0, url: null, qr: null, addresses: [] });
      return r;
    },
    remoteNewCode: () => Object.assign(window.__shell.remote, { code: '654321' }),
    remoteForgetAll: () => Object.assign(window.__shell.remote, { paired: 0 }),
    // full remote (step 8): RigBus's v2 members over a registry the test sets in window.__shell.v2 (the C++'s
    // devices / requests / basic lists); every body is kept in window.__shell.bodies
    remoteSetFull: (b) => {
      const r = window.__shell.remote;
      r.fullRemote = b.on;
      if (b.on && r.on) Object.assign(r, { v2: true }, window.__shell.v2Lists());
      else for (const k of ['v2', 'devices', 'requests', 'basic', 'pending']) delete r[k];
      // RigBus.setV2: the restart's info goes to every onInfo listener too (deliverInfoSoon), not only the reply
      setTimeout(() => window.__rigShell.remoteInfo(JSON.stringify(r)), 0);
      return r;
    },
    remoteAllow: (b) => window.__shell.v2Decide(b, (d) => d.check === b.check && Object.assign(d, { tier: 'trusted',
      check: null })),
    remoteDeny: (b) => window.__shell.v2Decide(b, (d) => d.check !== null && Object.assign(d, { check: null })),
    remoteSetControl: (b) => window.__shell.v2Decide(b, (d) => Object.assign(d, { tier: 'control' })),
    remoteRemove: (b) => window.__shell.v2Decide(b, (d) => {
      window.__shell.v2.devices = window.__shell.v2.devices.filter((x) => x !== d);
      return true;
    }),
    remoteRemovePairing: (b) => {
      const v = window.__shell.v2;
      const n = v.basic.length;
      v.basic = v.basic.filter((p) => p.id !== b.id);
      return { ...Object.assign(window.__shell.remote, window.__shell.v2Lists()), ok: v.basic.length < n };
    },
    remotePublish: (b) => {
      if (window.__shell.published.length < 500) window.__shell.published.push(b.json);
      return { ok: true };
    },
    remoteReply: (b) => {
      window.__shell.replies.push([b.device, b.json]);
      return { ok: true };
    },
    // lane N2: RigSamples (the folder members answer as Finder would; the rescan as hostkit + rig_set_paths)
    userSamplesDir: () => ({ path: info.userSamplesDir, exists: true, roots: info.userSampleRoots }),
    rescanUserSamples: () => {
      window.__shell.rescans += 1;
      return { count: 0, instruments: [], packs: [], roots: info.userSampleRoots, errors: [] };
    },
    openUserSamplesFolder: () => {
      window.__shell.opened.push('userSamples');
      return { ok: true, path: info.userSamplesDir };
    },
    openFolder: (b) => {
      window.__shell.opened.push(b.kind);
      return { ok: true };
    },
    revealFile: (b) => (String(b.path).startsWith(info.recordingsDir) ? { ok: true } : { error: 'not allowed' }),
    openDoc: (b) => {
      window.__shell.opened.push(`doc:${b.name}`);
      return { ok: true };
    },
    // lane N9: RigUpdate (a release list with a 1.x release first, as after D44's 1.1.2; updateOpen as Swift:
    // only this repo's releases)
    updateInfo: () => ({ current: info.version, arch: 'arm64', supported: true, feed: true }),
    updateSetEnabled: (b) => {
      window.__shell.updateOn = b.on === true;
      return { ok: true, enabled: window.__shell.updateOn };
    },
    updateFetch: () => {
      if (!window.__shell.updateOn) return { error: 'off' }; // RigUpdate's own copy of the switch
      const R = 'https://github.com/ryanmye/worship-rig/releases';
      const rel = (tag) => ({ tag_name: tag, draft: false, prerelease: false, html_url: `${R}/tag/${tag}`,
        assets: ['Worship-Rig-arm64.dmg', 'Worship-Rig-arm64.zip'].map((name) => ({ name,
          browser_download_url: `${R}/download/${tag}/${name}` })) });
      window.__shell.updateFetches = (window.__shell.updateFetches || 0) + 1;
      return { status: 200, body: JSON.stringify([rel('v1.1.2'), rel('v2.1.0'), rel('v2.0.1')]) };
    },
    updateSaveCache: (b) => {
      window.__shell.updateCache = b.cache;
      return { ok: true };
    },
    updateOpen: (b) => {
      if (!/^https:\/\/github\.com\/ryanmye\/worship-rig\/releases(\/|$)/.test(b.url)) return { error: 'refused' };
      window.__shell.opened.push(`url:${b.url}`);
      return { ok: true, url: b.url, opened: false };
    },
    // lane N7: RigMenuBar (menu-bar mode, the login item): answers as the Swift does, records every call
    setMenuBarMode: (b) => {
      window.__shell.mb.push(['setMenuBarMode', b.on]);
      window.__shell.menuBar.on = b.on;
      return { ...window.__shell.menuBar, menuBarMode: b.on, tray: b.on };
    },
    getMenuBarState: () => ({ ...window.__shell.menuBar }),
    setLoginItem: (b) => {
      window.__shell.mb.push(['setLoginItem', b.on]);
      if (b.on && window.__shell.needsApproval) { // SMAppService .requiresApproval (n7-skeptic N10)
        window.__shell.menuBar.loginItem = false;
        return { ...window.__shell.menuBar, loginItemStatus: 'requiresApproval' };
      }
      window.__shell.menuBar.loginItem = b.on;
      return { ...window.__shell.menuBar, loginItemStatus: b.on ? 'enabled' : 'notRegistered' };
    },
    getLoginItem: () => {
      window.__shell.mb.push(['getLoginItem']);
      return { openAtLogin: window.__shell.menuBar.loginItem, status: window.__shell.menuBar.loginItem ? 'enabled'
        : 'notRegistered' };
    },
    // lane N8: RigHotkeys (Carbon RegisterEventHotKey): the swap; `taken` answers as eventHotKeyExistsErr does
    hotkeysApply: (b) => {
      const hk = window.__shell.hk;
      hk.swaps.push(b.accs.slice());
      hk.held = b.accs.filter((a) => !hk.taken.includes(a));
      hk.doc = b.doc;
      return { states: b.accs.map((a) => (hk.taken.includes(a) ? 'taken' : 'ok')),
        codes: b.accs.map((a) => (hk.taken.includes(a) ? -9878 : 0)), held: hk.held.length };
    },
    // lane N4: RigPads (the folder panel answers window.__shell.padPick; the listing is hostkit's JSON text of
    // window.__shell.padList: an array, or 'missing' for an unplugged drive)
    choosePadFolder: () => {
      const r = window.__shell.padPick || { canceled: true };
      if (r.path) window.__shell.padRoot = r.path;
      return r;
    },
    listPads: () => ({ json: window.__shell.padList === 'missing' ? '{"error":"missing"}'
      : JSON.stringify(window.__shell.padRoot ? window.__shell.padList || [] : []) }),
    usePadFolder: (b) => ({ error: 'missing', path: b.path }),
    // lane N3: RigFiles (the Mac's save panel; here the user always picks the suggested name)
    saveFile: (b) => {
      window.__shell.saves.push(b);
      const next = window.__shell.nextSave; // n3-skeptic F1: one scripted answer (a Cancel)
      if (next) {
        window.__shell.nextSave = null;
        return next;
      }
      return { saved: true, name: b.name, path: `/Users/ryan/Desktop/${b.name}` };
    },
  };
  Object.assign(window.__shell, { published: [], replies: [], bodies: [],
    v2: { devices: [], basic: [] },
    v2Lists() {
      const v = window.__shell.v2;
      const requests = v.devices.filter((d) => d.check !== null).map((d) => ({ device: d.id, name: d.name,
        address: d.address, check: d.check, sec: 100 }));
      return { devices: v.devices.map((d) => ({ ...d })), requests, pending: requests[0] || null,
        basic: v.basic.map((p) => ({ ...p })) };
    },
    v2Decide(b, fn) {
      const d = window.__shell.v2.devices.find((x) => x.id === b.device);
      const ok = !!(d && fn(d));
      return { ...Object.assign(window.__shell.remote, window.__shell.v2Lists()), ok };
    } });
  window.webkit = { messageHandlers: { rigShell: { postMessage: (b) => {
    window.__shell.calls.push(b.m);
    if (/^remote(Allow|Deny|SetControl|Remove|RemovePairing|SetFull)$/.test(b.m)) {
      window.__shell.bodies.push(JSON.parse(JSON.stringify(b)));
    }
    const h = handlers[b.m];
    return Promise.resolve(h ? h(b) : { error: `unknown method ${b.m}` });
  } } } };
}

const N0_FLAGS = { menuOwnsShortcuts: false, keepsAwake: false };
/**
 * A page of the real app. `platform`: the native shell's ('macos' | 'ipados'), or null for plain Chrome. `flags`: the
 * shell's menuOwnsShortcuts / keepsAwake (the N0 tests keep both false; the shipped Mac app has both true, lane N5).
 */
async function openApp({ platform = 'macos', info = {}, flags = N0_FLAGS, strip = [], setup = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await pinTheme(context, 'classic');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
  const requests = [];
  const errors = [];
  if (platform) {
    await context.route('**/__bridge/engine-api.json', (r) => r.fulfill({ status: 200, body: API,
      contentType: 'application/json' }));
    await context.route('**/js/main.js', async (route) => {
      const src = fs.readFileSync(path.join(APP, 'js/main.js'), 'utf8');
      assert.ok(src.includes(NEEDLE), 'main.js engine import changed: update this test');
      await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8',
        body: src.replace(NEEDLE, "import { AudioEngine } from './engine-bridge/select.js';") });
    });
    await context.addInitScript(() => { delete Navigator.prototype.requestMIDIAccess; });
    await context.addInitScript(fakeShell, { ...INFO, ...info, platform });
    await context.addInitScript({ content: documentStartScript({ platform, ...flags }) });
    // a shell without some members (lane N7: one without the menu-bar ones, as before N7)
    if (strip.length) await context.addInitScript((names) => { for (const n of names) delete window.rig[n]; }, strip);
  }
  if (setup) await setup(context); // lane N6b: bindings that must exist before the page
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  await page.goto(`${origin}/${platform ? '?engine=bridge-mock' : ''}`);
  await waitRigReady(page, { timeout: 45000 });
  // Settings mounts after __rig.ready (a lazy import): opening it before then shows the placeholder, which the mount
  // then hides again (main.js viewsReady; the same in Chrome)
  await page.evaluate(() => window.__rig.viewsReady);
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const until = (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  return { context, page, errors, requests, ev, until };
}

async function openSettings(a) {
  await a.page.click('#btn-settings');
  await a.page.waitForSelector('#view-settings.open', { timeout: 15000 });
}
async function cat(a, id) {
  await a.page.click(`#view-settings [role=tab][data-cat="${id}"]`);
  await a.until((c) => !document.querySelector(`#view-settings [role=tabpanel][data-cat="${c}"]`).hidden, id);
}
/** SETTINGS2: Settings › Mac › Phone remote (a subpage of Mac). */
async function openRemote(a) {
  await a.page.click('#view-settings [data-testid="settings-open-remote"]');
  await a.until(() => document.querySelector('#view-settings [data-testid="settings-subpage-mac"]')?.dataset.sub
    === 'remote');
}
const panelText = (a, id) => a.ev((c) => document.querySelector(`#view-settings [role=tabpanel][data-cat="${c}"]`)
  .textContent.replace(/\s+/g, ' '), id);
/** An export's JSON without its `exportedAt` stamp (two exports a few ms apart differ only there). */
const unstamped = (text) => {
  const o = JSON.parse(text);
  delete o.exportedAt;
  return o;
};
const tabIds = (a) => a.ev(() => [...document.querySelectorAll('#view-settings [role=tab][data-cat]')]
  .map((t) => t.dataset.cat));

test('native Mac app: flags, merged __rigShell, Settings without Chrome wording, Back up now', { timeout: 240000 },
  async (t) => {
    const a = await openApp({ platform: 'macos' });
    try {
      await t.test('window.rig is the shell’s; the controller merged its quit hook into __rigShell', async () => {
        const r = await a.ev(() => ({
          shell: window.rig.shell, isElectron: window.rig.isElectron, platform: window.rig.platform,
          menuOwnsShortcuts: window.rig.menuOwnsShortcuts, keepsAwake: window.rig.keepsAwake,
          engine: /BridgeEngine/.test(window.__rig.engine.constructor.name),
          menu: typeof window.__rigShell.menu, menuReady: window.__rigShell.menuReady(),
          call: typeof window.__rigShell.call, native: window.__rigShell.native,
          recording: window.__rigShell.recording(), library: window.__rigShell.library(),
        }));
        assert.deepEqual(r, { shell: 'native', isElectron: false, platform: 'macos', menuOwnsShortcuts: false,
          keepsAwake: false, engine: true, menu: 'function', menuReady: true, call: 'function',
          native: true, recording: false, library: null });
        assert.equal(a.requests.filter((p) => p.includes('native-shell')).length, 0, 'the files are injected');
      });

      await t.test('a menu id from the shell reaches the page (openSettings opens Settings)', async () => {
        await a.ev(() => window.__rigShell.menu('openSettings'));
        await a.page.waitForSelector('#view-settings.open', { timeout: 15000 });
        await a.page.locator('#view-settings .st-close').first().click();
        await a.until(() => !document.querySelector('#view-settings.open'));
      });

      // lane N7: the shell's setMenuBarMode / setLoginItem (native-shell 90-menubar.js) bring Settings › Mac › Menu
      // bar: the mode, the menu-bar songs, Low-resource and Open at login; still no mini panel (that is Chrome's)
      await t.test('lane N7: Settings › Mac › Menu bar: the mode and Open at login go through the shell; no mini panel',
        async () => {
          await openSettings(a);
          assert.ok((await tabIds(a)).includes('mac'));
          await cat(a, 'mac');
          const sec = () => a.ev(() => {
            const s = document.querySelector('#view-settings [data-section="menubar"]');
            const q = (id) => s.querySelector(`[data-testid="${id}"]`);
            return {
              h: s.querySelector('h2').textContent, aria: s.getAttribute('aria-label'),
              mode: q('setting-mb-mode') ? q('setting-mb-mode').getAttribute('aria-pressed') : null,
              set: !!q('setting-mb-set'),
              mini: !!document.querySelector('[data-testid="setting-mb-open-mini"]'),
              loginHint: !!s.querySelector('.st-mb-login-hint'),
              login: q('setting-mb-login') ? q('setting-mb-login').getAttribute('aria-pressed') : null,
              low: !!q('setting-mb-lowres'),
              text: s.textContent.replace(/\s+/g, ' '),
            };
          });
          // Settings › open reads the login item from the shell (getLoginItem: openAtLogin true in the fake)
          await a.until(() => window.__shell.mb.some((c) => c[0] === 'getLoginItem'));
          await a.until(() => document.querySelector('#view-settings [data-testid="setting-mb-login"]')
            .getAttribute('aria-pressed') === 'true');
          const mb = await sec();
          assert.deepEqual({ ...mb, text: undefined }, { h: 'Menu bar', aria: 'Menu bar', mode: 'false', set: true,
            mini: false, loginHint: false, login: 'true', low: true, text: undefined });
          assert.ok(!/Chrome|mini panel/i.test(mb.text), mb.text);
          assert.match(mb.text, /Closing the window keeps the sound running/);
          // main.js mirrors settings.menuBarMode at start (false) and on every change
          assert.deepEqual((await a.ev(() => window.__shell.mb)).filter((c) => c[0] === 'setMenuBarMode'),
            [['setMenuBarMode', false]]);
          await a.page.click('#view-settings [data-testid="setting-mb-mode"]');
          await a.until(() => window.__shell.mb.some((c) => c[0] === 'setMenuBarMode' && c[1] === true));
          assert.equal(await a.ev(() => window.__rig.store.get().settings.menuBarMode), true);
          await a.page.click('#view-settings [data-testid="setting-mb-login"]');
          await a.until(() => window.__shell.mb.some((c) => c[0] === 'setLoginItem' && c[1] === false));
          // n7-skeptic N10: macOS wants the user's OK: the switch stays off and Settings says where to allow it
          await a.ev(() => { window.__shell.needsApproval = true; });
          await a.page.click('#view-settings [data-testid="setting-mb-login"]');
          await a.until(() => [...document.querySelectorAll('.toast')].some((x) => /Allow Worship Rig in System/
            .test(x.textContent)));
          await a.until(() => document.querySelector('#view-settings [data-testid="setting-mb-login"]')
            .getAttribute('aria-pressed') === 'false');
          // the shell's window events in menu-bar mode reach the controller (low-resource while hidden)
          await a.ev(() => window.__rigShell.menu('windowHidden'));
          await a.until(() => window.__rig.controller.status.lowResource === true);
          await a.ev(() => window.__rigShell.menu('windowShown'));
          await a.until(() => window.__rig.controller.status.lowResource === false);
          // popoverShown is status only (lowres2-critic R2)
          await a.ev(() => window.__rigShell.menu('popoverShown'));
          await a.until(() => window.__rig.controller.status.popoverOpen === true);
          await a.ev(() => window.__rigShell.menu('popoverHidden'));
          await a.page.click('#view-settings [data-testid="setting-mb-mode"]');
          await a.until(() => window.__shell.mb.filter((c) => c[0] === 'setMenuBarMode').at(-1)[1] === false);
        });

      await t.test('remote lane: Settings › Mac › Remote: off by default, on shows address, QR and code, live info',
        async () => {
          await cat(a, 'mac');
          // SETTINGS2: Mac shows one line for it; the Phone remote subpage holds the rest
          assert.equal(await a.page.textContent('#view-settings [data-testid="remote-summary"]'), 'Off');
          await openRemote(a);
          const q = (sel) => a.ev((x) => {
            const el = document.querySelector(`#view-settings [data-testid="${x}"]`);
            return el ? { hidden: !!el.closest('[hidden]'), text: el.textContent, pressed: el.getAttribute('aria-pressed'),
              disabled: !!el.disabled } : null;
          }, sel);
          await a.until(() => window.__shell.calls.includes('remoteInfo'));
          assert.equal((await q('setting-remote')).pressed, 'false', 'off by default (D34)');
          assert.equal((await q('remote-details')).hidden, true);
          await a.page.click('#view-settings [data-testid="setting-remote"]');
          await a.until(() => document.querySelector('#view-settings [data-testid="setting-remote"]')
            .getAttribute('aria-pressed') === 'true');
          assert.equal((await q('remote-details')).hidden, false);
          assert.match((await q('remote-url')).text, /open http:\/\/192\.168\.1\.20:8450\//);
          assert.equal((await q('remote-code')).text, 'Code 123456');
          assert.equal((await q('remote-window')).text, 'Phones can pair for 5:00.');
          assert.equal((await q('remote-paired')).text, '0 phones paired');
          assert.equal((await q('remote-forget')).disabled, true, 'nothing to forget');
          const qr = await a.ev(() => {
            const c = document.querySelector('#view-settings [data-testid="remote-qr"]');
            return { w: c.width, hidden: c.hidden, px: Array.from(c.getContext('2d').getImageData(16, 16, 1, 1).data) };
          });
          assert.deepEqual(qr, { w: (21 + 8) * 4, hidden: false, px: [0, 0, 0, 255] }, 'the first dark module');
          // the shell pushes a change (a phone paired)
          await a.ev(() => window.__rigShell.remoteInfo(JSON.stringify({ ...window.__shell.remote, paired: 2 })));
          await a.until(() => /2 phones/.test(document.querySelector('#view-settings [data-testid="remote-paired"]')
            .textContent));
          // UI skeptic S9: a Mac on two networks lists both addresses (the QR code opens the first)
          assert.equal((await q('remote-addresses')).hidden, true, 'one address: no list');
          await a.ev(() => window.__rigShell.remoteInfo(JSON.stringify({ ...window.__shell.remote,
            addresses: [{ name: 'en0', ip: '192.168.1.20' }, { name: 'en1', ip: '10.0.0.5' }] })));
          await a.until(() => document.querySelectorAll('#view-settings [data-testid="remote-addresses"] li')
            .length === 2);
          assert.match((await q('remote-addresses')).text, /en1: http:\/\/10\.0\.0\.5:8450\//);
          // S7: no address any more (the Mac left the network): the old QR code goes away
          await a.ev(() => window.__rigShell.remoteInfo(JSON.stringify({ ...window.__shell.remote, url: null,
            pairUrl: null, qr: null, addresses: [] })));
          await a.until(() => getComputedStyle(document.querySelector('#view-settings [data-testid="remote-qr"]'))
            .display === 'none');
          await a.ev(() => window.__rigShell.remoteInfo(JSON.stringify(window.__shell.remote)));
          await a.page.click('#view-settings [data-testid="remote-new-code"]');
          await a.until(() => /654321/.test(document.querySelector('#view-settings [data-testid="remote-code"]')
            .textContent));
          await a.ev(() => window.__rigShell.remoteInfo(JSON.stringify({ ...window.__shell.remote, paired: 2 })));
          await a.page.click('#view-settings [data-testid="settings-subpage-back"]');
          await a.until(() => /^On · 2 phones paired/.test(document.querySelector(
            '#view-settings [data-testid="remote-summary"]').textContent));
          await openRemote(a);
          await a.page.click('#view-settings [data-testid="setting-remote"]');
          await a.until(() => document.querySelector('#view-settings [data-testid="setting-remote"]')
            .getAttribute('aria-pressed') === 'false');
          assert.equal((await q('remote-details')).hidden, true);
          assert.equal(await a.ev(() => document.querySelector('#view-settings [data-testid="remote-summary"]')
            .textContent), 'Off');
          // remoteInfo: Settings' and (full remote, step 8) remote-mac.js's at boot
          const remoteCalls = (await a.ev(() => window.__shell.calls)).filter((m) => /^remote/.test(m));
          assert.ok(remoteCalls.includes('remoteInfo'));
          assert.deepEqual(remoteCalls.filter((m) => m !== 'remoteInfo'),
            ['remoteSetEnabled', 'remoteNewCode', 'remoteSetEnabled']);
          assert.ok((await a.ev(() => window.__shell.states)) > 0, 'the controller publishes through rig.busPublish');
        });

      await t.test('SETTINGS2: Mac › Phone remote is a subpage: the "remote" deep link and a search hit open it, Esc '
        + 'goes back', async () => {
        const sub = () => a.ev(() => window.__rig.views.settings.subpage);
        await a.ev(() => window.__rig.ctx.closeSettings());
        await a.until(() => !window.__rig.views.settings.isOpen);
        await a.ev(() => window.__rig.ctx.openSettings({ section: 'remote' })); // the request banner's link
        await a.until(() => window.__rig.views.settings.subpage?.key === 'remote');
        assert.deepEqual(await sub(), { cat: 'mac', key: 'remote', dynamic: false });
        assert.equal(await a.page.textContent('#view-settings [data-testid="settings-subpage-title"]'), 'Phone remote');
        assert.equal(await a.page.isVisible('#view-settings [data-testid="setting-remote"]'), true);
        assert.equal(await a.page.isVisible('#view-settings [data-section="menubar"]'), false, 'Mac makes way');
        await a.page.keyboard.press('Escape');
        await a.until(() => !window.__rig.views.settings.subpage);
        assert.equal(await a.ev(() => window.__rig.views.settings.isOpen), true, 'Esc went back, Settings stays');
        assert.equal(await a.page.isVisible('#view-settings [data-section="menubar"]'), true);
        // a search hit inside it opens it; clearing the search leaves it where it is
        const n = await a.ev(() => window.__rig.views.settings.v6.search('Full remote'));
        assert.ok(n >= 1, `hits: ${n}`);
        assert.equal((await sub())?.key, 'remote');
        await a.ev(() => window.__rig.views.settings.v6.search(''));
        await a.page.click('#view-settings [data-testid="settings-subpage-back"]');
        await a.until(() => !window.__rig.views.settings.subpage);
        assert.equal(await a.ev(() => document.activeElement?.dataset.testid), 'settings-open-remote',
          'the focus back on the row that opened it');
      });

      await t.test('About: version and build from getInfo, the folders; no Chrome / Electron / local server', async () => {
        await cat(a, 'about');
        await a.until(() => /2\.0\.0/.test(document.querySelector('#view-settings .st-about').textContent));
        const about = await a.ev(() => [...document.querySelectorAll('#view-settings .st-about dt')]
          .map((dt) => [dt.textContent, dt.nextElementSibling.textContent]));
        assert.deepEqual(about, [['Version', '2.0.0 (Mac app)'], ['Build', '7'], ['Backups', INFO.backupsDir],
          ['Recordings', INFO.recordingsDir], ['Licenses', 'PolyForm Noncommercial 1.0.0; 3 license files (LICENSE, '
            + 'LICENSES.md, third-party notices) in the app’s Licenses folder'],
          ['Privacy', 'Privacy policy: what stays here and what is sent (opens in your browser)']]);
        // lane-privacy: a plain target=_blank link, which RigNavigationDelegate hands to the system browser
        assert.deepEqual(await a.ev(() => {
          const l = document.querySelector('#view-settings .st-about [data-testid="about-privacy"]');
          return [l.getAttribute('href'), l.target, l.rel];
        }), ['https://ryanmye.github.io/worship-rig/privacy.html', '_blank', 'noopener']);
        assert.ok((await a.ev(() => window.__shell.calls)).includes('getInfo'));
      });

      // lane N9: the update check through the shell (70-update.js → updateInfo / updateFetch / updateOpen)
      await t.test('lane N9: About › Check now offers 2.1.0 (not 1.1.2), Download opens it; the switch in Mac',
        async () => {
          await cat(a, 'about');
          const now = '#view-settings [data-testid="update-check-now"]';
          await a.until((q) => !!document.querySelector(`${q}:not([hidden])`), now);
          await a.page.click(now);
          await a.until(() => /Version 2\.1\.0 is available\. You have 2\.0\.0\./
            .test(document.querySelector('#view-settings [data-testid="update-status"]').textContent));
          assert.equal(await a.ev(() => JSON.parse(window.__shell.updateCache).latest), '2.1.0');
          await a.page.click('#view-settings [data-testid="update-download"]');
          const dmg = 'https://github.com/ryanmye/worship-rig/releases/download/v2.1.0/Worship-Rig-arm64.dmg';
          await a.until((u) => window.__shell.opened.includes(`url:${u}`), dmg);
          await a.until(() => !document.querySelector('#view-settings [data-testid="update-how"]').hidden);
          await cat(a, 'mac');
          const sw = '#view-settings [data-section="updates-check"] [data-testid="setting-update-check"]';
          assert.equal(await a.page.getAttribute(sw, 'aria-pressed'), 'true');
          await a.page.click(sw);
          await a.until(async () => (await window.rig.getUpdateStatus()).enabled === false);
          assert.equal(await a.ev(() => window.__rig.store.get().settings.updateCheck), false);
          // off means no request: About's Check now is hidden, and rig.checkForUpdate sends nothing
          assert.equal(await a.ev((q) => document.querySelector(q).hidden, now), true);
          assert.equal((await a.ev(() => window.rig.checkForUpdate())).enabled, false);
          assert.equal(await a.ev(() => window.__shell.updateFetches), 1);
          assert.equal(await a.ev(() => window.__shell.updateOn), false, 'Swift was told the switch is off');
          await a.page.click(sw);
          await a.until(async () => (await window.rig.getUpdateStatus()).enabled === true);
          const calls = (await a.ev(() => window.__shell.calls)).filter((m) => /^update/.test(m));
          assert.equal(calls.filter((m) => m === 'updateInfo').length, 1, 'one checker for the page');
          assert.equal(calls.filter((m) => m === 'updateFetch').length, 1, 'only Check now fetched');
        });

      await t.test('Library & Backup: the app’s copy, Back up now goes through the shell', async () => {
        await cat(a, 'library');
        const text = await panelText(a, 'library');
        assert.ok(!/Chrome and the Mac app|In Chrome|run in the Mac app/.test(text), text);
        assert.ok(text.includes('This app keeps its own library'), text);
        await a.page.getByRole('button', { name: 'Back up now' }).click();
        await a.until(() => window.__shell.backups.length === 1);
        const b = await a.ev(() => window.__shell.backups[0]);
        assert.equal(b.m, 'backupNow');
        assert.equal(JSON.parse(b.json).schema, 2, 'the library JSON text');
        await a.until(() => [...document.querySelectorAll('.toast')].some((x) => /Backup saved/.test(x.textContent)));
      });

      await t.test('every Settings panel: no "In Chrome" / "Chrome and the Mac app" / "browser’s permission"',
        async () => {
          const ids = await tabIds(a);
          const hits = [];
          for (const id of ids) {
            const text = await panelText(a, id);
            for (const re of [/In Chrome/, /Chrome and the Mac app/, /in the Mac app\./, /mini panel/]) {
              if (re.test(text)) hits.push(`${id}: ${re}`);
            }
          }
          assert.deepEqual(hits, []);
        });

      await t.test('the v6 Settings summaries: About names the version, Library the automatic backups', async () => {
        await a.until(() => !!document.querySelector('[data-testid="settings-sum-about"]'));
        await a.until(() => /Version 2\.0\.0/.test(document.querySelector('[data-testid="settings-sum-about"]')
          .textContent));
        const lib = await a.ev(() => document.querySelector('[data-testid="settings-sum-library"]').textContent);
        assert.ok(/backed up|automatic backups/.test(lib), lib);
        assert.ok((await tabIds(a)).includes('mac'), 'remote lane (D45): Mac › Remote');
      });

      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });

// Full remote, REMOTE-FULL §9 step 8: the Mac side in the real app over the real native-shell files. remote-host.js
// loads only once "Full remote (beta)" is on; Settings › Mac › Remote shows the request card (the check number,
// Allow passes it, the 1 s lock), the devices and the basic-page pairings, names as text; a v2 message runs on the
// real store and its patch and ack go back through the shell; "Edited from" toast and Revert line; the request
// banner; the 'pick' variant mounted on its own; Full remote off disposes remote-host.
const EVIL_NAME = 'Ryan’s <img src=x onerror="window.__pwned=1"> iPhone';
test('full remote (step 8): Full remote switch, request card, devices, a v2 op end to end, Edited from, banner',
  { timeout: 240000 }, async (t) => {
    const a = await openApp({ platform: 'macos' });
    try {
      await a.ev((name) => {
        window.__shell.v2.devices = [
          { id: 'd1', name, tier: 'control', address: '192.168.1.30', check: 47, pendingSec: 100, lastSeenSec: 3,
            trustedSinceSec: null, trustEndsSec: null },
          { id: 'd2', name: 'iPad', tier: 'trusted', address: '192.168.1.31', check: null, pendingSec: 0,
            lastSeenSec: 125, trustedSinceSec: 7300, trustEndsSec: 35900 },
        ];
        window.__shell.v2.basic = [{ id: 'p7', address: '192.168.1.40', usedSec: 30 }];
      }, EVIL_NAME);
      const q = (sel) => a.ev((x) => {
        const el = document.querySelector(`#view-settings [data-testid="${x}"]`);
        return el ? { hidden: !!el.closest('[hidden]'), text: el.textContent, pressed: el.getAttribute('aria-pressed'),
          disabled: !!el.disabled } : null;
      }, sel);

      await t.test('off by default: remote-mac.js is up, remote-host.js never requested', async () => {
        await a.until(() => !!window.__rig.remoteMac);
        assert.equal(await a.ev(() => window.__rig.remoteMac.host), null);
        assert.equal(a.requests.filter((p) => p.endsWith('/remote-host.js')).length, 0);
        await openSettings(a);
        await cat(a, 'mac');
        await openRemote(a); // SETTINGS2: Settings › Mac › Phone remote
        assert.equal((await q('setting-remote-full')).pressed, 'false', 'Full remote is off by default (D49)');
        assert.equal((await q('remote-full')).hidden, true);
      });

      await t.test('Remote on, then Full remote: remote-host starts; the card (pick) and the devices, as text',
        async () => {
          await a.page.click('#view-settings [data-testid="setting-remote"]');
          await a.until(() => document.querySelector('#view-settings [data-testid="setting-remote"]')
            .getAttribute('aria-pressed') === 'true');
          await a.page.click('#view-settings [data-testid="setting-remote-full"]');
          await a.until(() => !!window.__rig.remoteMac.host, null, 15000);
          assert.equal(a.requests.filter((p) => p.endsWith('/remote-host.js')).length, 1);
          const card = await a.ev(() => {
            const c = document.querySelector('#view-settings [data-testid="remote-request"]');
            return { device: c.dataset.device, title: c.querySelector('.st-remote-req-title').textContent,
              shown: !!c.querySelector('[data-testid="remote-req-check"]'),
              nums: [...c.querySelectorAll('[data-testid="remote-req-pick"]')].map((b) => Number(b.dataset.n)),
              imgs: c.querySelectorAll('img').length,
              pickDisabled: [...c.querySelectorAll('[data-testid="remote-req-pick"]')].every((b) => b.disabled) };
          });
          // Ryan 2026-11-29: the default is 'pick': three numbers, the check among them, the number not shown
          assert.equal(card.nums.length, 3);
          assert.ok(card.nums.includes(47));
          assert.deepEqual({ ...card, nums: undefined }, { device: 'd1', title: `${EVIL_NAME} asks for full access.`,
            shown: false, nums: undefined, imgs: 0, pickDisabled: true });
          assert.equal(await a.ev(() => window.__pwned), undefined);
          const rows = await a.ev(() => [...document.querySelectorAll('#view-settings [data-testid="remote-device"]')]
            .map((r) => [r.dataset.device, r.querySelector('[data-testid="remote-device-meta"]').textContent]));
          assert.deepEqual(rows, [['d1', ' · Control · 192.168.1.30 · asks for full access'],
            ['d2', ' · Full access · 192.168.1.31']]);
          const times = await a.ev(() => [...document.querySelectorAll(
            '#view-settings [data-testid="remote-device-times"]')].map((e) => e.textContent));
          assert.deepEqual(times, ['last seen just now',
            'last seen 2 min ago · full access since 2 h ago · ends in 9 h 58 min']);
          assert.match((await q('remote-basic')).text, /basic page · 192\.168\.1\.40/);
        });

      await t.test('picking the phone’s number after the 1 s lock allows with it; Full access', async () => {
        await a.until(() => !document.querySelector('#view-settings [data-testid="remote-req-pick"]').disabled, null,
          3000);
        await a.page.click('#view-settings [data-testid="remote-req-pick"][data-n="47"]');
        await a.until(() => !document.querySelector('#view-settings [data-testid="remote-request"]'));
        const bodies = await a.ev(() => window.__shell.bodies.filter((b) => b.m === 'remoteAllow'));
        assert.deepEqual(bodies, [{ device: 'd1', check: 47, m: 'remoteAllow' }]);
        assert.equal(await a.ev(() => document.querySelector('#view-settings [data-testid="remote-device"]')
          .dataset.tier), 'trusted');
        assert.equal(await a.ev(() => window.rig.remote.tier('d1')), 'trusted', 'the tier map from the reply');
        assert.equal(await a.ev(() => document.querySelector('#view-settings [data-testid="remote-device-control"]')
          .disabled), true, 'S2: a decision locks the buttons for a moment');
      });

      await t.test('a v2 op from a trusted device runs on the real store; patch and ack go back; Edited from',
        async () => {
          await a.page.locator('#view-settings .st-close').first().click();
          await a.until(() => !document.querySelector('#view-settings.open'));
          const id = await a.ev(() => window.__rig.store.get().settings.currentSongId);
          const path = `songs.${id}.patch.slots.0.gain`;
          await a.ev(({ path: p }) => {
            window.__rigShell.remoteTiers('{"d1":"trusted","d2":"trusted"}');
            window.__rigShell.remoteV2(JSON.stringify({ device: 'd2', tier: 'trusted', name: 'iPad', now: 'trusted' }),
              JSON.stringify({ t: 'op', id: 'c1', op: 'set', path: p, value: 0.37 }));
          }, { path });
          await a.until(() => window.__shell.replies.length > 0);
          assert.deepEqual(await a.ev(() => window.__shell.replies.map(([d, j]) => [d, JSON.parse(j)])),
            [['d2', { t: 'ack', id: 'c1', ok: true }]]);
          assert.equal(await a.ev((i) => window.__rig.store.get().songs[i].patch.slots[0].gain, id), 0.37);
          const patch = await a.ev(() => window.__shell.published.map((j) => JSON.parse(j)).find((m) => m.t === 'patch'
            && m.cause === 'c1'));
          assert.deepEqual(patch.set, [[path, 0.37]]);
          assert.equal(patch.by, 'd2');
          // step 8: remote-host's Revert snapshot is main.js's ctx.macBaseline: the ctl names the current song
          await a.ev(() => window.__rig.remoteMac.host.flush());
          await a.until((i) => window.__shell.published.map((j) => JSON.parse(j))
            .some((m) => m.t === 'ctl' && m.baseline && m.baseline.id === i), id);
          await a.until(() => [...document.querySelectorAll('.toast')].some((x) => x.textContent.includes(
            'Edited from iPad')));
          await a.until(() => [...document.querySelectorAll('[data-testid="revert-song"], [data-testid="v6-revert"]')]
            .some((b) => b.getAttribute('data-edited-from') === 'Last change from iPad'));
          // a device removed meanwhile (not in the map): dropped, no ack
          await a.ev(({ path: p }) => {
            window.__rigShell.remoteTiers('{"d1":"trusted"}');
            window.__rig.remoteMac.host.receive({ device: 'd2', tier: 'trusted', name: 'iPad' },
              { t: 'op', id: 'c2', op: 'set', path: p, value: 0.5 });
          }, { path });
          await new Promise((r) => setTimeout(r, 300));
          assert.equal(await a.ev(() => window.__shell.replies.length), 1);
        });

      await t.test('D56: a charts device\'s chart edit for the song on screen needs `live` (asked on its page); with '
        + 'it, written at once and the Mac says who', async () => {
        const st = await a.ev(() => {
          const id = window.__rig.store.get().settings.currentSongId;
          return { id, state: window.__rig.controller.songState(id)?.state ?? null };
        });
        if (st.state !== 'playing') {
          await a.until((i) => window.__rig.controller.songState(i)?.state === 'playing', st.id, 10000);
        }
        const before = await a.ev((i) => JSON.stringify(window.__rig.store.get().songs[i].chart ?? null), st.id);
        const send = (id, live) => a.ev(([i, k, l]) => {
          window.__rigShell.remoteTiers('{"d1":"trusted","d5":"charts"}');
          const msg = { t: 'op', id: k, op: 'setChart', args: [i, { text: '[C]New [G]chart' }] };
          if (l) msg.live = true;
          window.__rigShell.remoteV2(JSON.stringify({ device: 'd5', tier: 'charts', name: 'Guest', now: 'charts' }),
            JSON.stringify(msg));
        }, [st.id, id, live]);
        const ackOf = async (id) => {
          await a.until((k) => window.__shell.replies.some(([, j]) => JSON.parse(j).id === k), id);
          return a.ev((k) => JSON.parse(window.__shell.replies.find(([, j]) => JSON.parse(j).id === k)[1]), id);
        };
        await send('ch1', false);
        assert.deepEqual(await ackOf('ch1'), { t: 'ack', id: 'ch1', ok: false, error: 'need-confirm',
          ret: { needConfirm: true, songId: st.id } });
        assert.equal(await a.ev((i) => JSON.stringify(window.__rig.store.get().songs[i].chart ?? null), st.id),
          before, 'not confirmed: nothing written');
        await send('ch2', true);
        assert.equal((await ackOf('ch2')).ok, true);
        await a.until((i) => window.__rig.store.get().songs[i].chart?.text === '[C]New [G]chart', st.id);
        await a.until(() => [...document.querySelectorAll('.toast')].some((x) => x.textContent.includes(
          'Chart updated by Guest')));
        assert.equal(await a.ev(() => document.querySelector('[data-testid="chart-chip"]')), null, 'no chooser');
      });

      await t.test('a pending request shows a banner; under Lock it says to unlock first', async () => {
        await a.ev(() => {
          window.__shell.v2.devices.push({ id: 'd3', name: 'Laptop', tier: 'control', address: '192.168.1.32',
            check: 63, pendingSec: 100 });
          window.__rigShell.remoteInfo(JSON.stringify(Object.assign(window.__shell.remote, window.__shell.v2Lists())));
        });
        await a.until(() => /Laptop asks for full access: Settings › Mac › Remote/.test(document
          .querySelector('[data-testid="banner-remote-request"]')?.textContent || ''));
        await a.ev(() => window.__rig.store.set('settings.performLock', true));
        await a.until(() => /unlock, then Settings › Mac › Remote/.test(document
          .querySelector('[data-testid="banner-remote-request"]')?.textContent || ''));
        await a.ev(() => window.__rig.store.set('settings.performLock', false));
        await a.ev(() => {
          window.__shell.v2.devices = window.__shell.v2.devices.filter((d) => d.id !== 'd3');
          window.__rigShell.remoteInfo(JSON.stringify(Object.assign(window.__shell.remote, window.__shell.v2Lists())));
        });
        await a.until(() => !document.querySelector('[data-testid="banner-remote-request"]'));
      });

      await t.test('confirm (mounted on its own) shows the number; pick: a wrong pick is Not now, the right allows',
        async () => {
          const r = await a.ev(async () => {
            const m = await import('/js/views/settings-remote.js');
            const { h } = await import('/js/views/components/util.js');
            const { toggle } = await import('/js/views/components/buttons.js');
            window.__shell.v2.devices.push({ id: 'd4', name: 'Phone 4', tier: 'control', address: '192.168.1.33',
              check: 58, pendingSec: 100 });
            Object.assign(window.__shell.remote, window.__shell.v2Lists()); // what remoteInfo answers now
            const btn = (text, on, attrs = {}) => h('button', { type: 'button', ...attrs, on: { click: on } }, text);
            const row = (label, control, hint) => h('div', {}, label, control, hint);
            const view = m.mountRemote({ rig: window.rig, h, btn, row, toggle, allowVariant: 'confirm' });
            view.el.id = 'confirm-test';
            document.body.append(view.el);
            window.__confirmView = view;
            await view.refresh();
            const check = view.el.querySelector('[data-testid="remote-req-check"]');
            const out = { check: check ? check.textContent : null, allow: !!view.el.querySelector(
              '[data-testid="remote-req-allow"]'), picks: view.el.querySelectorAll('[data-testid="remote-req-pick"]')
              .length };
            window.__confirmView.destroy();
            view.el.remove();
            const pv = m.mountRemote({ rig: window.rig, h, btn, row, toggle }); // the default: pick
            pv.el.id = 'pick-test';
            document.body.append(pv.el);
            window.__pickView = pv;
            await pv.refresh();
            const view2 = pv;
            const nums = [...view2.el.querySelectorAll('[data-testid="remote-req-pick"]')]
              .map((b) => Number(b.dataset.n));
            return { nums, check: !!view2.el.querySelector('[data-testid="remote-req-check"]'), confirm: out };
          });
          assert.deepEqual(r.confirm, { check: 'Check number 58', allow: true, picks: 0 }, 'confirm still works');
          assert.equal(r.nums.length, 3);
          assert.ok(r.nums.includes(58));
          assert.equal(new Set(r.nums).size, 3);
          assert.equal(r.check, false, 'the number is not shown');
          const wrong = r.nums.find((n) => n !== 58);
          await a.page.click(`#pick-test [data-testid="remote-req-pick"][data-n="${wrong}"]`); // waits out the lock
          await a.until(() => window.__shell.bodies.some((b) => b.m === 'remoteDeny' && b.device === 'd4'));
          assert.equal(await a.ev(() => window.__shell.bodies.filter((b) => b.m === 'remoteAllow' && b.device === 'd4')
            .length), 0, 'a wrong number never reaches Allow');
          assert.match(await a.ev(() => document.querySelector('#pick-test [data-testid="remote-status"]').textContent),
            /isn’t the number on Phone 4/);
          await a.ev(() => {
            window.__shell.v2.devices.find((d) => d.id === 'd4').check = 58;
            const now = Object.assign(window.__shell.remote, window.__shell.v2Lists());
            window.__rigShell.remoteInfo(JSON.stringify(now));
          });
          await a.page.click('#pick-test [data-testid="remote-req-pick"][data-n="58"]');
          await a.until(() => window.__shell.bodies.some((b) => b.m === 'remoteAllow' && b.device === 'd4'));
          assert.deepEqual(await a.ev(() => window.__shell.bodies.filter((b) => b.m === 'remoteAllow').at(-1)),
            { device: 'd4', check: 58, m: 'remoteAllow' });
          await a.ev(() => {
            window.__pickView.destroy();
            document.getElementById('pick-test').remove();
          });
        });

      await t.test('Full remote off: remote-host disposed; zero console errors, no HTTP >= 400', async () => {
        await openSettings(a);
        await cat(a, 'mac');
        if (!(await a.ev(() => window.__rig.views.settings.subpage))) await openRemote(a);
        await a.page.click('#view-settings [data-testid="setting-remote-full"]');
        await a.until(() => window.__rig.remoteMac.host === null);
        assert.equal((await q('remote-full')).hidden, true);
        assert.deepEqual(a.errors, []);
      });
    } finally {
      await a.context.close();
    }
  });

test('KBD (D42): the Mac app over the bridge routes by source: song {inputs}, play {from}, Edit shows Played from',
  { timeout: 180000 }, async () => {
    const a = await openApp({ platform: 'macos' });
    try {
      assert.equal(await a.ev(() => window.__rig.engine.noteSources), true, 'the core advertises noteSource');
      const sent = (op) => a.ev((o) => window.__bridgeMock.received.filter((m) => m.op === o), op);
      // a layer set to a keyboard that isn't plugged in goes out as Any (the song never goes silent); its channel acts
      const id = await a.ev(() => window.__rig.store.currentSong().id);
      await a.ev((x) => {
        window.__rig.store.set(`songs.${x}.patch.slots.0.keyboard`, 'Imaginary Keys');
        window.__rig.store.set(`songs.${x}.patch.slots.1.channel`, 4);
      }, id);
      await a.until(() => window.__bridgeMock.received.some((m) => m.op === 'song' && Array.isArray(m.inputs)
        && m.inputs[1] && m.inputs[1].channel === 4));
      const last = (await sent('song')).filter((m) => Array.isArray(m.inputs)).at(-1).inputs;
      assert.equal(last.length, 16);
      assert.deepEqual(last.slice(0, 2), [null, { channel: 4 }]);
      // the on-screen keys carry their source
      await a.ev(() => {
        window.__rig.controller.perform.noteOn(60, 90);
        window.__rig.controller.perform.noteOff(60);
      });
      await a.until(() => window.__bridgeMock.received.some((m) => m.op === 'play' && m.e === 'off' && m.from));
      const plays = (await sent('play')).filter((m) => m.n === 60);
      assert.deepEqual(plays.map((m) => [m.e, m.from && m.from.port]), [['on', '@ui'], ['off', '@ui']]);
      // Edit › the slot's Range has the Played from row, with the not-connected keyboard kept as a choice (D64: the
      // v6 Edit, its Range category; the classic slot panel's Where it plays went with the classic Edit)
      await a.ev(() => window.__rig.ctx.setView('edit'));
      await a.until(() => !!window.__rig.views.edit?.editState, null, 20000);
      await a.ev(() => window.__rig.views.edit.editState.select('slot:0'));
      await a.until(() => !!document.querySelector('[data-testid="v6e-cat-range"]'), null, 20000);
      await a.page.click('[data-testid="v6e-cat-range"]');
      await a.until(() => !!document.querySelector('#view-edit [data-testid="v6e-from-0"] [data-kbd-field="keyboard"]'),
        null, 20000);
      const opts = await a.ev(() => [...document.querySelectorAll('#view-edit [data-testid="v6e-from-0"] '
        + '[data-kbd-field="keyboard"] option')].map((o) => o.textContent));
      assert.equal(opts[0], 'Any keyboard');
      assert.ok(opts.some((o) => /Imaginary Keys/.test(o)), `the not-connected keyboard stays a choice: ${opts}`);
      await a.ev(() => window.__rig.ctx.setView('perform'));
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });

test('lane N8: Settings › Mac › Menu bar › Global shortcuts through the shell: Mac symbols, a press from Swift, '
  + 'Test, pause while recording, off', { timeout: 180000 }, async () => {
  const a = await openApp({ platform: 'macos', flags: { menuOwnsShortcuts: true, keepsAwake: true } });
  const WORKS = 'Worship Rig gets it. If another app also reacts, pick another.';
  const text = (id) => a.page.textContent(`#view-settings [data-testid="${id}"]`);
  const lastSwap = () => a.ev(() => window.__shell.hk.swaps.at(-1));
  try {
    // shell-mirror.js mirrors settings.hotkeys at start: off, so the one swap holds nothing
    await a.until(() => window.__shell.hk.swaps.length >= 1);
    assert.deepEqual(await lastSwap(), [], 'nothing registers while off');
    await openSettings(a);
    await cat(a, 'mac');
    assert.equal(await a.ev(() => !!document.querySelector('#view-settings [data-section="menubar"] '
      + '[data-testid="settings-hotkeys"]')), true, 'the block in Settings › Mac › Menu bar');
    await a.page.click('#view-settings [data-testid="setting-hotkeys-on"]');
    await a.until(() => (window.__shell.hk.swaps.at(-1) || []).length === 7);
    assert.equal(await a.ev(() => window.__shell.hk.doc === window.__rigShell.hotkeysDoc), true);
    // n0-skeptic O2: platform 'macos' is the Mac: symbols and the "macOS can't tell" hint
    assert.equal(await text('hotkey-nextSong'), '⌃⌥⌘]');
    assert.equal(await text('hotkey-masterUp'), '⌃⌥⌘=');
    assert.equal(await text('hotkey-mac-taken'),
      'macOS can’t tell apps when another app (Rectangle, Magnet, Raycast…) uses a shortcut. Test each one once.');
    await a.until(() => document.querySelector('#view-settings [data-testid="hotkey-state-panic"]').textContent !== '');
    assert.equal(await text('hotkey-state-panic'), 'Another app already uses this. Pick another.');
    assert.equal(await a.ev(() => document.querySelector('#view-settings [data-testid="hotkey-test-panic"]').disabled),
      true);
    assert.equal(await a.ev(() => document.querySelector('#view-settings [data-testid="hotkey-test-nextSong"]')
      .disabled), false);
    // a press from Swift (RigHotkeys.deliver → __rigShell.hotkey) steps the setlist like Perform's →
    const r = await a.ev(async () => {
      const st = window.__rig.store;
      const before = st.get().settings.currentSongId;
      const expectNext = st.neighbors().next?.id ?? null;
      const type = window.__rigShell.hotkey('Control+Alt+Command+]');
      const t0 = performance.now();
      while (st.get().settings.currentSongId === before && performance.now() - t0 < 5000) {
        await new Promise((res) => setTimeout(res, 50));
      }
      return { type, expectNext, after: st.get().settings.currentSongId,
        unknown: window.__rigShell.hotkey('Control+Alt+Command+Z') };
    });
    assert.equal(r.type, 'nextSong');
    assert.ok(r.expectNext, 'the factory setlist has a next song');
    assert.equal(r.after, r.expectNext);
    assert.equal(r.unknown, null);
    // Test: the press under test says Works and does not switch songs
    const songNow = () => a.ev(() => window.__rig.store.get().settings.currentSongId);
    const before = await songNow();
    await a.page.click('#view-settings [data-testid="hotkey-test-prevSong"]');
    assert.equal(await text('hotkey-result-prevSong'), 'Press ⌃⌥⌘[ in any app…');
    await new Promise((res) => setTimeout(res, 150)); // Settings arms the page's test mode (no Swift call)
    assert.equal(await a.ev(() => window.__rigShell.hotkey('Control+Alt+Command+[')), null, 'swallowed');
    await a.until((w) => document.querySelector('#view-settings [data-testid="hotkey-result-prevSong"]')
      .textContent === w, WORKS);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(await songNow(), before, 'a test of Previous song does not switch songs');
    // recording a combination lets go of ours (the keys must reach the page); Esc takes them back
    await a.page.click('#view-settings [data-testid="hotkey-nextSong"]');
    await a.until(() => (window.__shell.hk.swaps.at(-1) || [1]).length === 0);
    assert.equal(await a.ev(() => window.__rigShell.hotkey('Control+Alt+Command+]')), null, 'paused: nothing held');
    await a.page.keyboard.press('Escape');
    await a.until(() => (window.__shell.hk.swaps.at(-1) || []).length === 7);
    assert.equal(await a.ev(() => window.__rig.views.settings.isOpen), true, 'Esc stopped the recording only');
    // off: the swap to nothing; a late press does nothing
    await a.page.click('#view-settings [data-testid="setting-hotkeys-on"]');
    await a.until(() => (window.__shell.hk.swaps.at(-1) || [1]).length === 0);
    assert.equal(await a.ev(() => window.__rigShell.hotkey('Control+Alt+Command+]')), null);
    assert.ok(!a.requests.some((p) => p.includes('/native-shell/')), 'the shell files are injected, never fetched');
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

test('lane N7 gate: a Mac shell without setMenuBarMode / setLoginItem shows "Low-resource mode" only (LaneR O1)',
  { timeout: 120000 }, async () => {
    const a = await openApp({ platform: 'macos', strip: ['setMenuBarMode', 'getMenuBarState', 'setLoginItem',
      'getLoginItem', 'onMenuBarState'] });
    try {
      assert.equal(await a.ev(() => typeof window.rig.setMenuBarMode), 'undefined');
      await openSettings(a);
      assert.ok((await tabIds(a)).includes('mac'), 'rig.remote is a Mac-only feature too');
      await cat(a, 'mac');
      const mb = await a.ev(() => {
        const s = document.querySelector('#view-settings [data-section="menubar"]');
        return { h: s.querySelector('h2').textContent, mode: !!s.querySelector('[data-testid="setting-mb-mode"]'),
          set: !!s.querySelector('[data-testid="setting-mb-set"]'),
          login: !!s.querySelector('[data-testid="setting-mb-login"]'), hint: !!s.querySelector('.st-mb-login-hint'),
          mini: !!document.querySelector('[data-testid="setting-mb-open-mini"]'),
          low: !!s.querySelector('[data-testid="setting-mb-lowres"]') };
      });
      assert.deepEqual(mb, { h: 'Low-resource mode', mode: false, set: false, login: false, hint: false, mini: false,
        low: true });
      assert.deepEqual(await a.ev(() => window.__shell.mb), [], 'nothing asked of a shell that lacks the members');
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });

test('native iPad app: About says iPad app; no Mac category; Start here offers no computer keys (MIDIFB)',
  { timeout: 120000 }, async () => {
  const a = await openApp({ platform: 'ipados' });
  try {
    assert.equal(await a.ev(() => window.rig.platform), 'ipados');
    await openSettings(a);
    assert.ok(!(await tabIds(a)).includes('mac'));
    await cat(a, 'about');
    await a.until(() => /iPad app/.test(document.querySelector('#view-settings .st-about').textContent));
    // MIDIFB: the Start here card on the iPad offers no computer keys (today's Perform, then the v6 one)
    const lines = (card) => a.ev((which) => {
      const c = which === 'v6' ? window.__rig.views.v6.start : window.__rig.views.perform.startCard;
      const el = which === 'v6' ? c.card.el : c.el;
      const ns = { id: 'ns', name: 'Network Session 1', state: 'connected', selected: true };
      const out = {};
      c.setMidi({ available: true, connected: false, inputs: [] });
      out.none = el.textContent;
      c.setMidi({ available: true, connected: true, fallback: true, keyboard: false, name: 'Network Session 1',
        inputs: [ns] });
      out.fallback = el.textContent;
      c.setMidi({ available: true, connected: true, fallback: false, keyboard: true, name: 'Keystation 49' });
      out.keyboard = el.textContent;
      return out;
    }, card);
    const ipadCopy = (t, at) => {
      assert.doesNotMatch(t.none + t.fallback + t.keyboard, /computer|A S D F/, `${at}: no computer keys`);
      assert.match(t.none, /No keyboard yet\? Plug a MIDI keyboard into the iPad any time: it connects by itself\./);
      assert.match(t.fallback, /No keyboard picked yet: Worship Rig is listening on Network Session 1\. Play it if /);
      assert.match(t.keyboard, /Your keyboard is connected: just play\./);
    };
    // MIDIFB skeptic R1-2: no computer-key letters on the iPad piano, in the fallback (its built-in "Network Session
    // 1" is always there) or with nothing at all; the decision holds with a Magic Keyboard too (CONTRACT_CHANGES)
    const letters = (sel) => a.ev((q) => {
      const c = window.__rig.controller;
      const real = { ...c.status };
      const ns = { id: 'ns', name: 'Network Session 1', state: 'connected', selected: true };
      const out = { kbOn: window.__rig.store.get().settings.computerKeyboard !== false };
      c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
        connected: true, fallback: true, keyboard: false, name: 'Network Session 1', inputs: [ns] } } }));
      out.fallback = document.querySelectorAll(q).length;
      c.dispatchEvent(new CustomEvent('status', { detail: { ...real, midi: { ...real.midi, available: true,
        connected: false, fallback: true, keyboard: false, name: null, inputs: [] } } }));
      out.none = document.querySelectorAll(q).length;
      out.keys = document.querySelectorAll(q.replace(' .pkey-letter', ' .pkey')).length;
      c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status } }));
      return out;
    }, sel);
    const noLetters = (r, at) => {
      assert.ok(r.kbOn && r.keys > 0, `${at}: the computer keys are on and the piano is there (${JSON.stringify(r)})`);
      assert.deepEqual([r.fallback, r.none], [0, 0], `${at}: no computer-key letters on the iPad piano`);
    };
    // D64 (2.0.2): the classic Perform's copy and piano checks went with it
    await a.until(() => !!window.__rig.views.v6?.start);
    ipadCopy(await lines('v6'), 'v6');
    noLetters(await letters('.v6-perform .v6-keys .pkey-letter'), 'v6 Perform');
    await a.ev(() => window.__rig.ctx.setView('edit'));
    await a.until(() => document.body.dataset.view === 'edit' && !!document.querySelector('[data-testid="v6e-piano"]'));
    noLetters(await letters('[data-testid="v6e-piano"] .pkey-letter'), 'v6 Edit');
    await a.ev(() => window.__rig.ctx.setView('perform'));
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

// SOUNDS (2.3, D71): Swift's __rigShell.pluginSound through main.js, plugin-actions.js, the real controller and
// BridgeEngine to the core (MockNative), and back: the player's note and PANIC stop a plugin's recording.
test('SOUNDS (2.3): a plugin\'s recording through __rigShell in the Mac app; the player and PANIC stop it',
  { timeout: 120000 }, async () => {
  const a = await openApp({ platform: 'macos' });
  try {
    const from = { plugin: 'org.example.weather', session: 7, under: false };
    const ref = 'org.example.weather/rain';
    const sound = (req) => a.ev(([f, r]) => window.__rigShell.pluginSound(f, r), [from, req]);
    const play = () => sound({ op: 'play', id: 'rain', ref, loop: true, gain: 0.5, room: 0, fade: 2, offset: 0 });
    const said = (n) => a.until((k) => window.__shell.panelSent.filter((x) => x[0] === 'sound').length === k, n);
    await a.until(() => window.__rig.controller.canPlaySounds() && window.__rig.engine.ctx.state === 'running');
    // Swift tells the core which file the ref is; the page never sees the path
    await a.ev((r) => window.__rig.engine._link.request('sound', { action: 'file', owner: 'org.example.weather', ref: r,
      path: '/x/rain.wav' }), ref);
    assert.deepEqual(await play(), { ok: true, value: null });
    assert.deepEqual(await sound({ op: 'set', id: 'rain', gain: 0.2, fade: 1 }), { ok: true, value: { playing: true } });
    await a.ev(() => { const m = window.__rig.midi; m._inject([0x90, 60, 90]); m._inject([0x80, 60, 0]); });
    await said(1);
    assert.deepEqual(await sound({ op: 'set', id: 'rain', gain: 0.2 }), { ok: true, value: { playing: false } });
    assert.equal((await play()).error, 'busy', 'not at once after the player');
    await a.page.waitForTimeout(2200);
    assert.equal((await play()).ok, true);
    await a.ev(() => window.__rig.controller.panic());
    await said(2);
    assert.deepEqual(await a.ev(() => window.__shell.panelSent.filter((x) => x[0] === 'sound')), [
      ['sound', 'org.example.weather', 7, 'sounds.stopped', 'player'],
      ['sound', 'org.example.weather', 7, 'sounds.stopped', 'panic']]);
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

test('SONGMAKE (2.5): a plugin\'s song through __rigShell in the Mac app, with the engine\'s own instruments; the module '
  + 'loads on the first call; Undo in the toast', { timeout: 120000 }, async () => {
  const a = await openApp({ platform: 'macos' });
  try {
    const asked = [];
    a.page.on('request', (r) => asked.push(new URL(r.url()).pathname));
    const from = { plugin: 'org.example.moods', name: 'Moods' };
    // the page keeps the answer: Playwright may lose a promise that only an import waits on
    const songs = async (op, args) => {
      await a.ev(([f, r]) => {
        window.__songs = null;
        window.__rigShell.pluginSongs(f, r).then((v) => { window.__songs = v; });
      }, [from, { op, args }]);
      await a.until(() => window.__songs !== null);
      return a.ev(() => window.__songs);
    };
    assert.ok(!(await a.ev(() => performance.getEntriesByType('resource').some((r) => /plugin-songs/.test(r.name)))));
    const cur = await a.ev(() => window.__rig.store.get().settings.currentSongId);
    const pads = await songs('find', { kind: 'pad', limit: 2 });
    assert.equal(pads.ok, true, JSON.stringify(pads));
    assert.ok(asked.includes('/js/plugin-songs.js'));
    assert.equal(pads.ret.instruments[0].pack, 'Worship Rig');
    const made = await songs('make', { name: 'Harbour', song: { key: 'D', places: [
      { instrument: [{ id: pads.ret.instruments[0].id }], level: 0.4 }, { instrument: [{ name: 'Nobody Has This' }] }] } });
    assert.deepEqual(made.ret.missing, [{ place: 1, wanted: { name: 'Nobody Has This' } }]);
    const s = await a.ev((id) => window.__rig.store.getSong(id), made.ret.id);
    assert.deepEqual([s.plugin, s.patch.slots[0].gain, s.patch.slots[1], s.hearIn], [from.plugin, 0.4, null, 2]);
    assert.equal(await a.ev(() => window.__rig.store.get().settings.currentSongId), cur, 'never selected');
    await a.page.click('#toasts .toast:has-text("Moods added") button');
    await a.until((id) => !window.__rig.store.getSong(id), made.ret.id);
    // replaced while it is the song on Perform: it plays on, with its new places
    const live = await songs('make', { name: 'Live', song: { places: [{ instrument: [{ kind: 'pad' }] }] } });
    await a.ev((id) => window.__rig.controller.selectSong(id), live.ret.id);
    await a.until((id) => window.__rig.store.get().settings.currentSongId === id
      && !window.__rig.controller.status.loading, live.ret.id);
    const more = await songs('make', { name: 'Live', song: { fx: { reverb: { size: 0.9 } }, places: [
      { instrument: [{ kind: 'pad' }], level: 0.3 }, { instrument: [{ kind: 'organ' }] }, { instrument: [{ kind: 'bass' }] }] } });
    assert.deepEqual(more.ret, { id: live.ret.id, created: false, missing: [] });
    await a.until(() => document.querySelectorAll('[data-testid="v6-perform"] .v6-strip, .v6 [data-slot]').length >= 3
      && !window.__rig.controller.status.loading);
    assert.equal(await a.ev(() => window.__rig.store.get().settings.currentSongId), live.ret.id);
    assert.equal((await songs('remove', { id: live.ret.id })).error, 'busy');
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

// PANELS (2.2, PANEL.md): main.js's side of plugin panels in the shell: plugin-panels.js loads only when Swift's
// `pluginPanels` answer has a panel, the tab joins Perform's sidebar, pushes from Swift (__rigShell.pluginPanels /
// pluginPanel) draw, and the input goes back through rigShell. The iPad app never loads it, whatever Swift says.
test('PANELS (2.2): a plugin panel through __rigShell in the Mac app; none without one, none in the iPad app',
  { timeout: 180000 }, async (t) => {
  const ID = 'com.example.hello';
  const tab = { id: ID, title: 'Hello', name: 'Hello Panel', state: 'running', canStart: false, why: '' };
  const withPanel = (context) => context.addInitScript((a) => { window.__shell.panels = a; },
    { panels: [tab], items: { [ID]: [{ type: 'button', id: 'go', label: 'Go' }] } });
  await t.test('the Mac app with no panel: plugin-panels.js is never requested', async () => {
    const a = await openApp({ platform: 'macos' });
    try {
      await a.until(() => window.__shell.calls.includes('pluginPanels'));
      await a.page.waitForTimeout(300);
      assert.equal(a.requests.filter((p) => /plugin-panel/.test(p)).length, 0);
      assert.equal(await a.ev(() => window.__rig.pluginPanels), null);
      assert.equal(await a.ev(() => !!document.querySelector('[data-testid^="v6-sb-tab-plugin:"]')), false);
      // a push that lists a panel later loads it
      await a.ev((x) => {
        window.__shell.panels = { panels: [x], items: {} };
        window.__rigShell.pluginPanels([x]);
      }, tab);
      await a.until((s) => document.querySelector(s), `[data-testid="v6-sb-tab-plugin:${ID}"]`);
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });
  await t.test('the Mac app with a panel: the tab, a push from Swift, input back to Swift', async () => {
    const a = await openApp({ platform: 'macos', setup: withPanel });
    try {
      await a.until((s) => document.querySelector(s), `[data-testid="v6-sb-tab-plugin:${ID}"]`);
      assert.equal(a.requests.filter((p) => p.endsWith('/js/plugin-panels.js')).length, 1);
      await a.page.click(`[data-testid="v6-sb-tab-plugin:${ID}"]`);
      await a.until(() => document.querySelector('[data-testid="v6-plp-i-go"]'));
      await a.until(() => window.__shell.panelSent.some((x) => x[0] === 'shown' && x[2] === true));
      await a.page.click('[data-testid="v6-plp-i-go"]');
      await a.until((id) => window.__shell.panelSent.some((x) => x[0] === 'input' && x[1] === id && x[2] === 'go'), ID);
      await a.ev((id) => window.__rigShell.pluginPanel(id, { op: 'set', items: [
        { type: 'toggle', id: 'rain', label: 'Rain', value: false }] }), ID);
      await a.until(() => document.querySelector('[data-testid="v6-plp-i-rain"]'));
      await a.page.click('[data-testid="v6-plp-i-rain"]');
      await a.until(() => window.__shell.panelSent.some((x) => x[0] === 'input' && x[2] === 'rain' && x[3] === true));
      // the plugin stopped: Start goes to Swift
      await a.ev((x) => window.__rigShell.pluginPanels([{ ...x, state: 'stopped', canStart: true }]), tab);
      await a.page.click('[data-testid="v6-plp-start"]');
      await a.until((id) => window.__shell.panelSent.some((x) => x[0] === 'start' && x[1] === id), ID);
      // disabled: the tab goes
      await a.ev(() => window.__rigShell.pluginPanels([]));
      await a.until((s) => !document.querySelector(s), `[data-testid="v6-sb-tab-plugin:${ID}"]`);
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });
  await t.test('the iPad app: never loaded, never a tab, even when told of a panel', async () => {
    const a = await openApp({ platform: 'ipados', setup: withPanel });
    try {
      await a.page.waitForTimeout(500);
      await a.ev((x) => window.__rigShell.pluginPanels?.([x]), tab);
      await a.page.waitForTimeout(300);
      assert.equal(a.requests.filter((p) => /plugin-panel/.test(p)).length, 0);
      assert.equal(await a.ev(() => window.__rig.pluginPanels), null);
      assert.equal(await a.ev(() => window.__shell.calls.includes('pluginPanels')), false);
      assert.equal(await a.ev(() => !!document.querySelector('[data-testid^="v6-sb-tab-plugin:"]')), false);
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });
});

// UIFIX UI-21: the Quick sheet's device section named the Mac in the iPad app too (a hard-coded "This Mac")
// The Windows app: the same page with platform 'windows' (native/windows). Its words, what it leaves out, and a library
// made in the Mac app: exported there, imported here through Settings › Import…, every song and set as it was.
// RIG_WRITE_FIXTURE=1 writes that export to test/fixtures/library-2x, which the Windows app's self-test imports too.
test('the Windows app: Ctrl and "this PC", no Mac features; a Mac library comes over whole', { timeout: 240000 },
  async (t) => {
    const mac = await openApp({ platform: 'macos', flags: { menuOwnsShortcuts: true, keepsAwake: true } });
    let text = null;
    try {
      await mac.ev(() => {
        const { store, controller } = window.__rig;
        const id = store.get().songOrder[0];
        const next = store.get().songOrder[1];
        store.set(`songs.${id}.name`, 'Großer Gott ♪ 音');
        store.set(`songs.${id}.tempo`, 96);
        store.set(`songs.${id}.notes`, 'Strophe leise');
        controller.selectSong(id);
        const extra = structuredClone(store.getSong(id).patch.slots[0]);
        store.set(`songs.${id}.patch.slots`, [...store.getSong(id).patch.slots, extra, extra]);
        store.setChart(id, { text: '{title: Großer Gott}\n[C]Großer [G]Gott', format: 'chordpro' });
        store.set(`songs.${next}.scenes`, [{ name: 'Leise', slots: [] }]);
      });
      await mac.until(() => window.__rig.controller._debug().appliedId === window.__rig.store.get().songOrder[0]);
      await mac.ev(() => {
        const { store, controller } = window.__rig;
        const id = store.get().songOrder[0];
        controller.scenes.save(0, { name: 'Strophe' });
        store.set(`songs.${id}.patch.slots.0.gain`, 0.9);
        controller.scenes.save(1, { name: 'Refrain', comeIn: { bars: 2 } });
      });
      await openSettings(mac);
      await cat(mac, 'library');
      await mac.page.click('#view-settings .st-export');
      await mac.until(() => window.__shell.saves.length === 1);
      text = await mac.ev(() => window.__shell.saves[0].text);
      const o = JSON.parse(text);
      const s = o.songs[o.songOrder[0]];
      assert.equal(s.name, 'Großer Gott ♪ 音');
      assert.equal(s.scenes.length, 2);
      assert.deepEqual(s.snapIn, [null, { bars: 2 }]);
      assert.ok(s.patch.slots.length > 4, 'more than four sounds');
      assert.match(s.chart.text, /Großer \[G\]Gott/);
      assert.deepEqual(mac.errors, []);
      if (process.env.RIG_WRITE_FIXTURE) {
        fs.mkdirSync(path.join(ROOT, 'test/fixtures/library-2x'), { recursive: true });
        fs.writeFileSync(path.join(ROOT, 'test/fixtures/library-2x/mac.export.json'), text);
      }
    } finally {
      await mac.context.close();
    }

    const a = await openApp({ platform: 'windows', flags: { menuOwnsShortcuts: false, keepsAwake: true } });
    try {
      await t.test('titles and Settings', async () => {
        const titles = await a.ev(() => [...document.querySelectorAll('[title]')].map((x) => x.title));
        assert.ok(titles.includes('Record to WAV (Ctrl+R)'), titles.join(' | '));
        assert.ok(titles.some((x) => x.includes('(Ctrl+Shift+F)')));
        assert.deepEqual(titles.filter((x) => /[⌘⌥⌃]/.test(x)), []);
        await openSettings(a);
        const ids = await tabIds(a);
        assert.ok(!ids.includes('mac') && !ids.includes('plugins'), ids.join());
        await cat(a, 'samples');
        const samples = await panelText(a, 'samples');
        assert.match(samples, /Bringing sounds from a Mac/);
        assert.doesNotMatch(samples, /this Mac|Terminal/);
        await cat(a, 'about');
        assert.match(await panelText(a, 'about'), /\(Windows app\)/);
      });
      await t.test('Import… of the Mac’s export', async () => {
        await cat(a, 'library');
        const [chooser] = await Promise.all([a.page.waitForEvent('filechooser', { timeout: 15000 }),
          a.page.click('#view-settings .st-import')]);
        await chooser.setFiles({ name: 'Worship Rig library.json', mimeType: 'application/json', buffer: Buffer.from(text) });
        await a.until(() => [...document.querySelectorAll('.toast')].some((x) => /Library imported/.test(x.textContent)));
        const [here, there] = [JSON.parse(await a.ev(() => window.__rig.store.exportJSON())), JSON.parse(text)];
        assert.deepEqual(here.songs, there.songs);
        assert.deepEqual(here.songOrder, there.songOrder);
        assert.deepEqual(here.setlists, there.setlists);
      });
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });

for (const [platform, where] of [['windows', 'Windows’ sound settings'], ['macos', 'System Settings › Sound']]) test(
  `the app without a sound output (${platform}): no "one tap" page over it, the banner says what to do, nothing `
  + 'restarts; an output that comes plays', { timeout: 120000 }, async () => {
  const a = await openApp({ platform, setup: (c) => c.addInitScript(() => {
    let mock;
    window.__noSound = true;
    Object.defineProperty(window, '__bridgeMock', { get: () => mock, set: (m) => {
      mock = m;
      const audio = m.op_audio.bind(m);
      m.op_audio = (x) => { // as src/io: the device can't be opened, said once
        if (!window.__noSound || !/^(re)?start$/.test(x.action)) return audio(x);
        m._emit('state', m._state({ state: 'closed' }));
        return m._reply(x.id, true, m._state({ state: 'closed' }));
      };
    } });
  }) });
  try {
    const banner = () => a.ev(() => {
      const b = document.querySelector('.banner-msg').closest('[hidden]') ? null : document.querySelector('.banner-msg');
      return b && b.textContent;
    });
    await a.until(() => /No sound output\. Plug in/.test(document.querySelector('.banner-msg')?.textContent || ''));
    await a.page.waitForTimeout(3500);
    assert.ok((await banner()).includes(`Plug in headphones or an interface, or turn one on in ${where}.`), await banner());
    assert.equal(await a.ev(() => document.getElementById('overlay-start').hidden), true, 'no page over the app');
    assert.notEqual(await a.ev(() => document.getElementById('audio-text').textContent), 'Sound OK');
    const asked = await a.ev(() => window.__bridgeMock.received.filter((m) => m.op === 'audio').map((m) => m.action));
    assert.ok(!asked.includes('restart'), asked.join());
    await a.ev(() => {
      window.__noSound = false;
      window.__bridgeMock.op_audio({ v: 1, op: 'audio', action: 'start' });
    });
    await a.until(() => document.getElementById('audio-text').textContent === 'Sound OK');
    await a.until(() => !!document.querySelector('.banner-msg').closest('[hidden]'));
    assert.ok(!(await a.ev(() => [...document.querySelectorAll('.toast')].some((x) => /restarted/i.test(x.textContent)))));
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

test('UIFIX UI-21: Quick names the device: "This iPad", "This Mac", on Windows "This PC"',
  { timeout: 120000 }, async () => {
  for (const [platform, want] of [['ipados', 'This iPad'], ['macos', 'This Mac'], ['windows', 'This PC']]) {
    const a = await openApp({ platform });
    try {
      await a.page.click('[data-testid="v6-quick"]');
      await a.until(() => !!document.querySelector('.qs.open, .qs:not([hidden])'));
      const r = await a.ev(() => ({
        sections: [...document.querySelectorAll('.qs .qs-sec')].map((x) => x.getAttribute('aria-label')),
        cap: [...document.querySelectorAll('.qs .qs-sec .cap')].map((x) => x.textContent),
        lock: document.querySelector('.qs .qs-lock')?.textContent || '',
      }));
      assert.deepEqual(r.sections, ['This song', want, 'If something’s wrong'], platform);
      assert.ok(r.cap.includes(want), `${platform}: ${r.cap}`);
      assert.match(r.lock, new RegExp(`${want} can’t be changed`), platform);
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  }
});

test('Chrome (no window.rig) keeps its copy: Mode Chrome, the mini panel, the Open-at-login hint', { timeout: 120000 },
  async () => {
    const a = await openApp({ platform: null });
    try {
      assert.equal(await a.ev(() => window.rig === undefined && window.__rigShell === undefined), true);
      await openSettings(a);
      assert.ok(!(await tabIds(a)).includes('mac'));
      await cat(a, 'look');
      const mb = await a.ev(() => {
        const s = document.querySelector('#view-settings [data-section="menubar"]');
        return { h: s.querySelector('h2').textContent, mini: !!s.querySelector('[data-testid="setting-mb-open-mini"]'),
          mode: !!s.querySelector('[data-testid="setting-mb-mode"]'), login: !!s.querySelector('.st-mb-login-hint') };
      });
      assert.deepEqual(mb, { h: 'Menu bar', mini: true, mode: true, login: true });
      await cat(a, 'about');
      assert.ok((await panelText(a, 'about')).includes('Chrome'));
      // lane N3: Export library is still a browser download in Chrome, the store's text byte for byte
      await cat(a, 'library');
      const want = await a.ev(() => window.__rig.store.exportJSON());
      const [dl] = await Promise.all([a.page.waitForEvent('download', { timeout: 15000 }),
        a.page.click('#view-settings .st-export')]);
      assert.match(dl.suggestedFilename(), /^Worship Rig library \d{4}-\d{2}-\d{2}\.json$/);
      assert.deepEqual(unstamped(fs.readFileSync(await dl.path(), 'utf8')), unstamped(want));
      assert.deepEqual(a.errors, []);
    } finally {
      await a.context.close();
    }
  });

test('My Samples (lane N2): the folder, Open folder, Rescan through the shell, the GarageBand guide, the folders',
  { timeout: 180000 }, async (t) => {
    const samplesDir = '/Users/ryan/Music/Worship Rig/Samples';
    const a = await openApp({ platform: 'macos', info: { userSamplesDir: samplesDir, userSampleRoots: [samplesDir] } });
    try {
      await t.test('the members exist (revealFile on the Mac only)', async () => {
        const has = await a.ev(() => ['userSamplesDir', 'rescanUserSamples', 'openUserSamplesFolder', 'openFolder',
          'revealFile', 'openDoc'].filter((m) => typeof window.rig[m] === 'function'));
        assert.equal(has.length, 6, String(has));
      });
      await t.test('Settings › My Samples: the folder from getInfo, Open folder and Rescan through the shell', async () => {
        await openSettings(a);
        await cat(a, 'samples');
        await a.until((d) => document.querySelector('.st-samples-path')?.textContent === `Folder: ${d}`, samplesDir);
        assert.equal(await a.page.isHidden('.st-samples-note'), true, 'no "isn’t in this version of the app" note');
        await a.page.click('.st-samples-open');
        await a.until(() => window.__shell.opened.includes('userSamples'));
        const before = a.requests.filter((x) => x.includes('/api/user-samples')).length;
        await a.page.click('.st-samples-rescan');
        await a.until(() => window.__shell.rescans === 1 && !document.querySelector('.st-samples-rescan')?.disabled);
        // the shell's answer, then engine.reloadManifests: no route request (Chrome's path), no Reload button
        assert.equal(a.requests.filter((x) => x.includes('/api/user-samples')).length, before);
        assert.equal(await a.page.isVisible('.st-samples-reload'), false);
      });
      await t.test('the GarageBand guide opens through rig.openDoc (no window.open, the page stays)', async () => {
        const url = a.page.url();
        // the link sits in the "Bringing GarageBand instruments over" disclosure: a click as the user's would land
        await a.ev(() => document.querySelector('#view-settings .st-doc-link').click());
        await a.until(() => window.__shell.opened.includes('doc:garageband-import'));
        assert.equal(a.page.url(), url);
        assert.equal(a.context.pages().length, 1, 'no new window');
      });
      await t.test('Library & Backup: Open backups folder through the shell', async () => {
        await cat(a, 'library');
        await a.page.getByRole('button', { name: 'Open backups folder' }).click();
        await a.until(() => window.__shell.opened.includes('backups'));
      });
      await t.test('zero console errors, no HTTP >= 400', async () => {
        await a.page.waitForTimeout(300);
        assert.deepEqual(a.errors, []);
      });
    } finally {
      await a.context.close();
    }
    const ipad = await openApp({ platform: 'ipados' });
    try {
      const r = await ipad.ev(() => ({ reveal: typeof window.rig.revealFile,
        open: typeof window.rig.openUserSamplesFolder }));
      assert.deepEqual(r, { reveal: 'undefined', open: 'function' });
      assert.deepEqual(ipad.errors, []);
    } finally {
      await ipad.context.close();
    }
  });

test('My Pads (lane N4): Choose / Reload / unplugged / Rescan through the shell; the iPad shows the folder name',
  { timeout: 180000 }, async (t) => {
    const PADS = '/Volumes/Rig/Pads Ü';
    const LIST = [{ name: 'C Pad.wav', path: 'C Pad.wav' }, { name: 'Am pad.wav', path: 'Minor/Am pad.wav' },
      { name: 'Ambience.wav', path: 'Ambience.wav' }];
    const a = await openApp({ platform: 'macos' });
    let choosers = 0;
    a.page.on('filechooser', () => { choosers += 1; });
    try {
      await t.test('the members exist; start-up listed the shell\'s folder (none yet: nothing attached)', async () => {
        const has = await a.ev(() => ['choosePadFolder', 'listPads', 'usePadFolder']
          .filter((m) => typeof window.rig[m] === 'function'));
        assert.deepEqual(has, ['choosePadFolder', 'listPads', 'usePadFolder']);
        assert.ok(await a.ev(() => window.__shell.calls.includes('listPads')));
      });
      await t.test('Settings › My Pads: Choose pad folder… goes to the shell (no file input, no FSA picker)', async () => {
        await openSettings(a);
        await cat(a, 'samples');
        assert.equal(await a.page.textContent('.st-pads-choose'), 'Choose pad folder…');
        await a.ev(([p, l]) => Object.assign(window.__shell, { padPick: { path: p, name: 'Pads Ü' }, padList: l }),
          [PADS, LIST]);
        await a.page.click('.st-pads-choose');
        await a.until(() => /2 of 3 pad files matched to a key; not recognised: Ambience\.wav/
          .test(document.querySelector('.st-pad-status')?.textContent || ''));
        assert.deepEqual(await a.ev(() => window.__rig.store.get().settings.padFolder),
          { kind: 'electron', path: PADS, name: 'Pads Ü' });
        assert.equal(await a.page.textContent('.st-pad-info'), `Folder: ${PADS}`);
        assert.equal(await a.page.textContent('.st-pads-reload'), 'Reload');
        assert.equal(choosers, 0, 'no <input type=file> chooser');
        const files = await a.ev(() => [...window.__rig.engine.drone.files.values()].map((f) => f.name).sort());
        assert.deepEqual(files, ['Am pad.wav', 'C Pad.wav']);
      });
      await t.test('the drive unplugged: Reload says not found; plugged back in: Reload attaches again', async () => {
        await a.ev(() => { window.__shell.padList = 'missing'; });
        await a.page.click('.st-pads-reload');
        await a.until(() => document.querySelector('.st-pad-status')?.textContent
          === 'My Pads folder not found — is the drive plugged in?');
        await a.ev((l) => { window.__shell.padList = l; }, LIST);
        await a.page.click('.st-pads-reload');
        await a.until(() => /^2 of 3 /.test(document.querySelector('.st-pad-status')?.textContent || ''));
        await a.page.locator('#view-settings .st-close').first().click();
        await a.until(() => !document.querySelector('#view-settings.open'));
      });
      await t.test('Perform: the drone\'s pad line offers Rescan (the shell lists again), as in Electron', async () => {
        await a.ev(() => {
          const id = window.__rig.store.get().settings.currentSongId;
          window.__rig.store.set(`songs.${id}.drone.mode`, 'files');
        });
        // Perform's drone card (perform.js) or the v6 sidebar's drone module, whichever this layout mounts
        const BTN = '[data-testid="pad-folder-btn"], [data-testid="v6-drone-pads"]';
        await a.until((sel) => document.querySelector(sel)?.textContent === 'Rescan', BTN);
        const n = await a.ev(() => window.__shell.calls.filter((m) => m === 'listPads').length);
        await a.page.click(BTN);
        await a.until((k) => window.__shell.calls.filter((m) => m === 'listPads').length === k + 1, n);
        await a.until(() => /Pad folder rescanned: 2 keys found\./.test(document.body.textContent));
      });
      await t.test('zero console errors, no HTTP >= 400', async () => {
        await a.page.waitForTimeout(300);
        assert.deepEqual(a.errors, []);
      });
    } finally {
      await a.context.close();
    }
    const ipad = await openApp({ platform: 'ipados' });
    try {
      assert.equal(await ipad.ev(() => typeof window.rig.usePadFolder), 'undefined');
      await openSettings(ipad);
      await cat(ipad, 'samples');
      await ipad.ev((p) => Object.assign(window.__shell, { padPick: { path: p, name: 'Pads' },
        padList: [{ name: 'C.wav', path: 'C.wav' }] }), '/private/var/mobile/Library/Mobile Documents/Pads');
      await ipad.page.click('.st-pads-choose');
      await ipad.until(() => document.querySelector('.st-pad-info')?.textContent === 'Folder: Pads');
      assert.deepEqual(ipad.errors, []);
    } finally {
      await ipad.context.close();
    }
  });

test('B2 (lane N3): exports during a recording go through rig.saveText: no download, no page load, the take runs on; '
  + 'Import… reads the picked file', { timeout: 240000 }, async (t) => {
  const a = await openApp({ platform: 'macos' });
  const downloads = [];
  const loads = [];
  a.page.on('download', (d) => downloads.push(d.suggestedFilename()));
  a.page.on('framenavigated', (f) => {
    if (f === a.page.mainFrame()) loads.push(f.url());
  });
  const saves = () => a.ev(() => window.__shell.saves.map((b) => ({ name: b.name, text: b.text, base64: b.base64 })));
  const recOps = () => a.ev(() => window.__bridgeMock.received.filter((m) => m.op === 'rec').map((m) => m.action));
  try {
    const url0 = a.page.url();
    await a.ev(() => { window.__n3Marker = 'this page'; });

    await t.test('a recording runs (NativeRecorder over MockNative)', async () => {
      await a.ev(() => window.__rig.controller.record());
      await a.until(() => window.__rigShell.recording() === true);
      assert.deepEqual(await recOps(), ['start']);
    });

    await t.test('Settings › Export library → saveFile with the library text', async () => {
      await openSettings(a);
      await cat(a, 'library');
      const want = await a.ev(() => window.__rig.store.exportJSON());
      await a.page.click('#view-settings .st-export');
      await a.until(() => window.__shell.saves.length === 1);
      const [s0] = await saves();
      assert.match(s0.name, /^Worship Rig library \d{4}-\d{2}-\d{2}\.json$/);
      assert.deepEqual(unstamped(s0.text), unstamped(want));
      await a.page.locator('#view-settings .st-close').first().click();
      await a.until(() => !document.querySelector('#view-settings.open'));
    });

    await t.test('Edit › Library file: Export library and Export song', async () => {
      await a.ev(() => window.__rig.ctx.setView('edit'));
      await a.until(() => !!document.querySelector('[data-file="export-song"]'));
      const song = await a.ev(() => {
        const s = window.__rig.store.currentSong();
        return { name: s.name, text: window.__rig.store.exportSong(s.id) };
      });
      await a.ev(() => document.querySelector('[data-file="export"]').click());
      await a.ev(() => document.querySelector('[data-file="export-song"]').click());
      await a.until(() => window.__shell.saves.length === 3);
      await a.ev(() => window.__rig.ctx.setView('perform'));
      const [, lib, one] = await saves();
      assert.match(lib.name, /^Worship Rig library .*\.json$/);
      assert.equal(JSON.parse(lib.text).schema, 2);
      assert.match(one.name, /\.rig-song\.json$/);
      assert.deepEqual(unstamped(one.text), unstamped(song.text));
    });

    await t.test('the v6 song menu: Export this song…', async () => {
      await a.until(() => !!document.querySelector('[data-testid="v6-songmenu-btn"]'));
      await a.page.click('[data-testid="v6-songmenu-btn"]');
      await a.until(() => !!document.querySelector('[data-testid="v6-songmenu"]'));
      await a.page.click('[data-testid="v6-sm-export"]');
      await a.until(() => window.__shell.saves.length === 4);
      const s3 = (await saves())[3];
      assert.match(s3.name, /\.rig-song\.json$/);
      assert.equal(JSON.parse(s3.text).kind, 'song');
      await a.until(() => [...document.querySelectorAll('.toast')].some((x) => /Exported/.test(x.textContent)));
    });

    await t.test('n3-skeptic F1: Cancel in the save panel → saveFile answered {canceled}, no "Exported" toast',
      async () => {
        await a.ev(() => {
          window.__shell.nextSave = { canceled: true };
          window.__n3Toasts = [];
          window.__n3Obs = new MutationObserver((ms) => {
            for (const m of ms) {
              const at = m.target.nodeType === 1 ? m.target : m.target.parentElement;
              const el = at?.closest?.('.toast') || [...m.addedNodes].find((n) => n.classList?.contains('toast'));
              if (el) window.__n3Toasts.push(el.textContent);
            }
          });
          window.__n3Obs.observe(document.body, { subtree: true, childList: true, characterData: true });
        });
        await a.page.click('[data-testid="v6-songmenu-btn"]');
        await a.until(() => !!document.querySelector('[data-testid="v6-songmenu"]'));
        await a.page.click('[data-testid="v6-sm-export"]');
        await a.until(() => window.__shell.saves.length === 5);
        await a.page.waitForTimeout(400);
        const seen = await a.ev(() => {
          window.__n3Obs.disconnect();
          return window.__n3Toasts;
        });
        assert.ok(!seen.some((x) => /Exported/.test(x)), `toasts after a Cancel: ${JSON.stringify(seen)}`);
      });

    await t.test('any other <a download> on blob: / data: (as recorder.js downloadBlob) is taken over', async () => {
      await a.ev(() => {
        const click = (href, name) => {
          const x = document.createElement('a');
          x.href = href;
          x.download = name;
          document.body.append(x);
          x.click();
          x.remove();
        };
        click(URL.createObjectURL(new Blob([new Uint8Array([82, 73, 70, 70, 0, 255])], { type: 'audio/wav' })),
          'Rig take.wav');
        click('data:application/json,%7B%22a%22%3A1%7D', 'tiny.json');
      });
      await a.until(() => window.__shell.saves.length === 7);
      // each read is async (text vs arrayBuffer): the order of the two saves is not the order of the clicks
      const [wav, tiny] = (await saves()).slice(5).sort((x, y) => (x.name < y.name ? -1 : 1));
      assert.deepEqual(wav, { name: 'Rig take.wav', text: undefined, base64: 'UklGRgD/' });
      assert.deepEqual(tiny, { name: 'tiny.json', text: '{"a":1}', base64: undefined });
    });

    await t.test('nothing downloaded, the page never left, the recording was never stopped', async () => {
      await new Promise((r) => setTimeout(r, 500)); // a late download / navigation would show by now
      assert.deepEqual(downloads, []);
      assert.deepEqual(loads.filter((u) => !u.startsWith(url0.split('?')[0])), [], 'no main-frame load elsewhere');
      assert.equal(await a.ev(() => window.__n3Marker), 'this page');
      assert.equal(await a.ev(() => window.__rigShell.recording()), true);
      assert.deepEqual(await recOps(), ['start'], 'no rec stop reached the engine');
      await a.ev(() => window.__rig.controller.record());
      await a.until(() => window.__rigShell.recording() === false);
      assert.deepEqual(await recOps(), ['start', 'stop'], 'the check sees a stop when there is one');
      await a.until(() => document.getElementById('rec-time').textContent === '00:00'); // not "Saving…" for good
    });

    await t.test('Settings › Import… reads the picked file (the song exported above comes back as a copy)',
      async () => {
        const one = (await saves())[2];
        const n0 = await a.ev(() => window.__rig.store.get().songOrder.length);
        await openSettings(a);
        await cat(a, 'library');
        const [chooser] = await Promise.all([a.page.waitForEvent('filechooser', { timeout: 15000 }),
          a.page.click('#view-settings .st-import')]);
        await chooser.setFiles({ name: one.name, mimeType: 'application/json', buffer: Buffer.from(one.text) });
        await a.until((n) => window.__rig.store.get().songOrder.length === n + 1, n0);
        await a.until(() => [...document.querySelectorAll('.toast')]
          .some((x) => /Imported 1 song/.test(x.textContent)));
      });

    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

test('N5: the shipped Mac flags (menuOwnsShortcuts, keepsAwake): the menu owns ⌘E ⌘R ⌘. ⌘⇧F, the quit path, '
  + 'window visibility', { timeout: 240000 }, async () => {
  // n5-skeptic S3: the probe from the review, as a test. The app with the flags RigHost.shellConfig ships on the Mac
  const asked = [];
  const a = await openApp({ platform: 'macos', flags: { menuOwnsShortcuts: true, keepsAwake: true } });
  try {
    const flags = await a.ev(() => ({ menu: window.rig.menuOwnsShortcuts, awake: window.rig.keepsAwake,
      stop: typeof window.__rigShell.stopRecording, state: typeof window.__rigShell.recordingState,
      query: typeof window.__rigShell.quitQuery, quitStop: typeof window.__rigShell.quitStop,
      visible: typeof window.__rigShell.windowVisible, wakeLock: (() => {
        let st = null;
        window.__rig.controller.onStatus((s) => { st = s; })();
        return st ? st.wakeLock : null;
      })() }));
    assert.deepEqual(flags, { menu: true, awake: true, stop: 'function', state: 'function', query: 'function',
      quitStop: 'function', visible: 'function', wakeLock: false }, 'keepsAwake: no navigator.wakeLock');
    asked.push(...(await a.ev(() => window.__shell.calls.filter((m) => m === 'windowState'))));
    assert.deepEqual(asked, ['windowState'], 'the page asked windowState once on load');

    // ⌘E / ⌘R / ⌘. / ⌘⇧F: the page neither acts nor preventDefaults (the native menu does it, once)
    const view0 = await a.ev(() => window.__rig.store.get().settings.view);
    const keys = await a.ev(() => {
      const out = [];
      for (const [key, code, shiftKey] of [['e', 'KeyE', false], ['r', 'KeyR', false], ['.', 'Period', false],
        ['F', 'KeyF', true]]) {
        const ev = new KeyboardEvent('keydown', { key, code, metaKey: true, shiftKey, bubbles: true,
          cancelable: true });
        document.body.dispatchEvent(ev);
        out.push(ev.defaultPrevented);
      }
      return { out, view: window.__rig.store.get().settings.view, rec: window.__rigShell.recording() };
    });
    assert.deepEqual(keys, { out: [false, false, false, false], view: view0, rec: false });

    // the menu's id toggles once
    await a.ev(() => window.__rigShell.menu('toggleView'));
    await a.until((v) => window.__rig.store.get().settings.view !== v, view0);
    await a.ev(() => window.__rigShell.menu('toggleView'));
    await a.until((v) => window.__rig.store.get().settings.view === v, view0);

    // quitQuery (the pristine case is controller-tested: the view toggles above already touched the store)
    const q0 = JSON.parse(await a.ev(() => window.__rigShell.quitQuery()));
    assert.deepEqual({ ...q0, library: undefined }, { hooked: true, recording: false, state: 'idle',
      library: undefined });
    await a.ev(() => window.__rig.store.set('song.tempo', 93));
    await a.until(() => typeof JSON.parse(window.__rigShell.quitQuery()).library === 'string');

    // rig:window-visible → <html data-window-hidden>, both ways
    const vis = await a.ev(() => {
      window.__rigShell.windowVisible(false);
      const hidden = document.documentElement.hasAttribute('data-window-hidden');
      window.__rigShell.windowVisible(true);
      return [hidden, document.documentElement.hasAttribute('data-window-hidden')];
    });
    assert.deepEqual(vis, [true, false]);

    // quitStop: nothing recording; then a real (MockNative) take: quitQuery says recording, quitStop stops it
    assert.deepEqual(JSON.parse(await a.ev(() => window.__rigShell.quitStop(500))), { stopped: true,
      recording: false });
    const r = await a.ev(async () => {
      await window.__rig.controller.record();
      const t = Date.now();
      while (!window.__rigShell.recording() && Date.now() - t < 4000) await new Promise((x) => setTimeout(x, 50));
      const q = JSON.parse(window.__rigShell.quitQuery());
      const s = JSON.parse(await window.__rigShell.quitStop(3000));
      return { q: q.recording, state: q.state, s, after: window.__rigShell.recording(),
        idle: window.__rig.recorder.state };
    });
    assert.deepEqual(r, { q: true, state: 'recording', s: { stopped: true, recording: false }, after: false,
      idle: 'idle' });
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
  }
});

test('lane N6b: Settings › My Samples › Import from GarageBand / Logic through the shell and the real importer page',
  { timeout: 240000 }, async (t) => {
    const L = buildLibrary();
    const S = await startExsServer();
    const home = path.join(L.T, 'home', 'Samples');
    let imp = null; // the importer page, made on the first call (as RigImporter makes its hidden web view)
    let a = null;
    const relay = async (body) => {
      // RigImporter.handle: garageBandStatus / Cancel without a page answer at once; the rest go to the page
      if (!imp && body.m === 'garageBandStatus') return { state: 'idle', items: [], busy: null, noPage: true };
      if (!imp && body.m === 'garageBandCancel') return { ok: false };
      if (!imp) {
        imp = await openImporterPage(browser, S.base, { lib: L.lib, T: L.T, home, ms: 5,
          onProgress: (snap) => a?.page.evaluate((j) => window.__rigShell.garageBandProgress(j), JSON.stringify(snap))
            .catch(() => {}) });
      }
      const args = body.m === 'garageBandImport' ? { keys: body.keys } : body.m === 'garageBandScan'
        ? { reindex: body.reindex === true } : {};
      return imp.request(body.m, args);
    };
    try {
      a = await openApp({ platform: 'macos', info: { userSamplesDir: home, userSampleRoots: [home] },
        setup: async (context) => {
          await context.exposeFunction('__gbRelay', async (json) => JSON.stringify(await relay(JSON.parse(json))));
          await context.addInitScript(() => {
            const h = window.webkit.messageHandlers.rigShell;
            const post = h.postMessage;
            h.postMessage = (b) => (/^garageBand/.test(b.m) ? (window.__shell.calls.push(b.m),
            window.__gbRelay(JSON.stringify(b)).then((s) => JSON.parse(s))) : post(b));
          });
        } });
      await t.test('the members are the shell\'s; Settings shows the button, nothing scans before it is pressed',
        async () => {
          const has = await a.ev(() => ['garageBandScan', 'garageBandImport', 'garageBandCancel', 'garageBandStatus',
            'onGarageBandProgress'].filter((m) => typeof window.rig[m] === 'function'));
          assert.equal(has.length, 5, String(has));
          await openSettings(a);
          await cat(a, 'samples');
          const open = a.page.locator('[data-testid="gb-open"]');
          await open.scrollIntoViewIfNeeded();
          assert.equal(await open.textContent(), 'Import from GarageBand / Logic…');
          assert.equal(imp, null, 'no importer page until asked');
        });
      await t.test('Import…: the list from the importer page (native m4a converter), tick, Import, progress, done',
        async () => {
          await a.page.click('[data-testid="gb-open"]');
          await a.until(() => !!document.querySelector('[data-testid="gb-list"]'), undefined, 30000);
          // the native converter: no "install ffmpeg" advice, which would change nothing here (n6b-skeptic U1)
          assert.equal(await a.page.locator('[data-testid="gb-encoder"]').count(), 0);
          await a.page.click('[data-testid="gb-pick-test-grand-piano"]');
          await a.page.click('[data-testid="gb-pick-test-strings-ensemble"]');
          await a.page.click('[data-testid="gb-import"]');
          await a.until(() => /2 instruments are in My Samples now/.test(document
            .querySelector('[data-testid="gb-progress-summary"]')?.textContent || ''), undefined, 60000);
          const states = await a.ev(() => [...document.querySelectorAll('[data-testid="gb-progress"] .st-gb-prow')]
            .map((r) => r.dataset.state));
          assert.deepEqual(states, ['done', 'done']);
          for (const id of ['test-grand-piano', 'test-strings-ensemble']) {
            const m = JSON.parse(fs.readFileSync(path.join(home, id, 'manifest.json'), 'utf8'));
            assert.equal(m.instruments[0].ext, 'm4a');
          }
        });
      await t.test('step 5: the automatic Rescan goes through the shell (rig.rescanUserSamples), once', async () => {
        await a.until(() => window.__shell.rescans >= 1);
        await a.until(() => /instrument picker under/.test(document.querySelector('[data-testid="gb-rescan-state"]')
          ?.textContent || ''));
        await a.page.waitForTimeout(400);
        assert.equal(await a.ev(() => window.__shell.rescans), 1);
        const calls = (await a.ev(() => window.__shell.calls)).filter((m) => /^garageBand/.test(m));
        assert.ok(calls.includes('garageBandScan') && calls.includes('garageBandImport'), String(calls));
      });
      await t.test('zero console errors in both pages, no HTTP >= 400', async () => {
        assert.deepEqual(a.errors, []);
        assert.deepEqual(imp.errors, []);
        assert.deepEqual(S.served.filter(([, st]) => st >= 400), []);
      });
    } finally {
      await imp?.page.close();
      await a?.context.close();
      S.close();
      L.cleanup();
    }
  });
