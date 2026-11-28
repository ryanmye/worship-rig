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
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { ROOT, documentStartScript } from '../../unit/native-shell/fake-shell.mjs';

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
  window.__shell = { calls: [], backups: [], saves: [], opened: [], rescans: 0, mb: [],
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
  window.webkit = { messageHandlers: { rigShell: { postMessage: (b) => {
    window.__shell.calls.push(b.m);
    const h = handlers[b.m];
    return Promise.resolve(h ? h(b) : { error: `unknown method ${b.m}` });
  } } } };
}

const N0_FLAGS = { menuOwnsShortcuts: false, keepsAwake: false };
/**
 * A page of the real app. `platform`: the native shell's ('macos' | 'ipados'), or null for plain Chrome. `flags`: the
 * shell's menuOwnsShortcuts / keepsAwake (the N0 tests keep both false; the shipped Mac app has both true, lane N5).
 */
async function openApp({ platform = 'macos', info = {}, flags = N0_FLAGS, strip = [] } = {}) {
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
          await a.page.click('#view-settings [data-testid="setting-remote"]');
          await a.until(() => document.querySelector('#view-settings [data-testid="setting-remote"]')
            .getAttribute('aria-pressed') === 'false');
          assert.equal((await q('remote-details')).hidden, true);
          assert.deepEqual((await a.ev(() => window.__shell.calls)).filter((m) => /^remote/.test(m)),
            ['remoteInfo', 'remoteSetEnabled', 'remoteNewCode', 'remoteSetEnabled']);
          assert.ok((await a.ev(() => window.__shell.states)) > 0, 'the controller publishes through rig.busPublish');
        });

      await t.test('About: version and build from getInfo, the folders; no Chrome / Electron / local server', async () => {
        await cat(a, 'about');
        await a.until(() => /2\.0\.0/.test(document.querySelector('#view-settings .st-about').textContent));
        const about = await a.ev(() => [...document.querySelectorAll('#view-settings .st-about dt')]
          .map((dt) => [dt.textContent, dt.nextElementSibling.textContent]));
        assert.deepEqual(about, [['Version', '2.0.0 (Mac app)'], ['Build', '7'], ['Backups', INFO.backupsDir],
          ['Recordings', INFO.recordingsDir], ['Licenses', 'PolyForm Noncommercial 1.0.0; 3 license files (LICENSE, '
            + 'LICENSES.md, third-party notices) in the app’s Licenses folder']]);
        assert.ok((await a.ev(() => window.__shell.calls)).includes('getInfo'));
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
        await a.ev(() => window.__rig.store.set('settings.uiV6', true));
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
      // Edit › the slot's Where it plays has the Played from row, with the not-connected keyboard kept as a choice
      await a.ev(() => window.__rig.ctx.setView('edit'));
      await a.until(() => !!document.querySelector('#view-edit [data-kbd]'), null, 20000);
      const opts = await a.ev(() => [...document.querySelectorAll('#view-edit [data-kbd] [data-kbd-field="keyboard"] '
        + 'option')].map((o) => o.textContent));
      assert.equal(opts[0], 'Any keyboard');
      await a.ev(() => window.__rig.ctx.setView('perform'));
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

test('native iPad app: About says iPad app; no Mac category', { timeout: 120000 }, async () => {
  const a = await openApp({ platform: 'ipados' });
  try {
    assert.equal(await a.ev(() => window.rig.platform), 'ipados');
    await openSettings(a);
    assert.ok(!(await tabIds(a)).includes('mac'));
    await cat(a, 'about');
    await a.until(() => /iPad app/.test(document.querySelector('#view-settings .st-about').textContent));
    assert.deepEqual(a.errors, []);
  } finally {
    await a.context.close();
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
      await a.ev(() => window.__rig.store.set('settings.uiV6', true));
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
    });

    await t.test('Settings › Import… reads the picked file (the song exported above comes back as a copy)',
      async () => {
        await a.ev(() => window.__rig.store.set('settings.uiV6', false));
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
