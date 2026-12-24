// The Windows app's document-start script (native/windows/src/shell/page/bridge.js, then app/js/native-shell, then
// windows.js) in a vm, over a fake chrome.webview: the messages both ways, and that every call the page can make has an
// answer in the shell (native/windows/src/shell/ops.cpp).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, SEPARATOR, documentStartScript } from './fake-shell.mjs';

const PAGE = path.join(ROOT, 'native/windows/src/shell/page');
const read = (n) => fs.readFileSync(path.join(PAGE, n), 'utf8');
const SCRIPT = [read('bridge.js'), documentStartScript({ platform: 'windows', menuOwnsShortcuts: false, keepsAwake: true }),
  read('windows.js')].join(SEPARATOR);
const flush = () => new Promise((r) => setImmediate(r));

function page({ location = { protocol: 'rig:', host: 'app' }, frame = false } = {}) {
  const sent = [];
  const listeners = {};
  let deliver = null;
  class Navigator {}
  Navigator.prototype.requestMIDIAccess = () => 'the browser’s';
  const html = { dataset: { mode: 'dark' } };
  const win = {
    chrome: { webview: { postMessage: (m) => sent.push(m), addEventListener: (t, f) => { deliver = f; } } },
    location, Navigator, navigator: new Navigator(), console, setTimeout, clearTimeout, btoa,
    document: { documentElement: html }, MutationObserver: class { constructor(f) { win.toneChanged = f; } observe() {} },
    CustomEvent: class {}, dispatchEvent() {}, URL,
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
  };
  win.window = win;
  win.top = frame ? {} : win;
  vm.runInNewContext(SCRIPT, win);
  return { win, sent, html, listeners, deliver: (d) => deliver({ data: d }),
    calls: () => sent.filter((s) => s[0] === 'S').map((s) => JSON.parse(s.slice(1))) };
}

test('engine messages go out as text and come in as batches, early ones parked', () => {
  const { win, sent, deliver } = page();
  deliver({ e: [{ ev: 'tick' }, [{ ev: 'state' }]] });
  assert.equal(win.__rigNative.queue.length, 1);
  win.webkit.messageHandlers.rig.postMessage({ v: 1, op: 'hello', none: undefined });
  assert.equal(sent.at(-1), 'E{"v":1,"op":"hello"}');
  const got = [];
  win.__rigNative.receive = (b) => got.push(b);
  deliver({ e: [{ re: 1 }] });
  assert.equal(got.length, 1);
  assert.equal(win.navigator.requestMIDIAccess, undefined, 'keyboards come through the app');
});

test('rigShell: an answer reaches its own call, an unknown one nobody', async () => {
  const { win, calls, deliver } = page();
  const a = win.rig.getInfo();
  const b = win.rig.backupNow('{}');
  const [x, y] = calls();
  assert.equal(x.b.m, 'getInfo');
  assert.deepEqual(y.b, { json: '{}', m: 'backupNow' });
  deliver({ r: y.id, v: { path: 'C:\\x' } });
  deliver({ r: 'other-1', v: 1 });
  deliver({ r: x.id, x: 'no' });
  assert.equal((await b).path, 'C:\\x');
  assert.equal((await a).error, 'no', 'a refusal is an {error}, as on the Mac');
});

test('the app’s questions: values, promises and errors come back', async () => {
  const { win, sent } = page();
  win.__rigWin.ask('1', async () => ({ n: 1 }));
  win.__rigWin.ask('2', () => { throw new Error('broken'); });
  win.__rigWin.ask('3', () => undefined);
  await flush();
  const a = sent.filter((s) => s[0] === 'A').map((s) => JSON.parse(s.slice(1)));
  assert.deepEqual(a.find((m) => m.id === '1').v, { n: 1 });
  assert.match(a.find((m) => m.id === '2').x, /broken/);
  assert.equal(a.find((m) => m.id === '3').v, null);
});

test('a frame, or a page that isn’t the app’s, gets no handlers', () => {
  assert.equal(page({ frame: true }).win.webkit, undefined);
  assert.equal(page({ location: { protocol: 'https:', host: 'app' } }).win.webkit, undefined);
});

test('window.rig on Windows: what the alpha has, and nothing of the Mac’s', () => {
  const { win } = page();
  assert.equal(win.rig.platform, 'windows');
  assert.equal(win.rig.shell, 'native');
  assert.equal(win.rig.menuOwnsShortcuts, false, 'the page binds Ctrl+. Ctrl+E Ctrl+R itself');
  for (const k of ['backupNow', 'latestBackup', 'getInfo', 'saveText', 'rescanUserSamples', 'openUserSamplesFolder', 'openFolder',
    'openDoc', 'choosePadFolder', 'listPads', 'busPublish', 'revealFile', 'copyDetails', 'openLogs', 'openReleases']) {
    assert.equal(typeof win.rig[k], 'function', k);
  }
  for (const k of ['setHotkeys', 'testHotkey', 'setMenuBarMode', 'getMenuBarState', 'onMenuBarState', 'setLoginItem', 'getLoginItem']) {
    assert.equal(typeof win.rig[k], 'function', k);
  }
  for (const k of ['info', 'setEnabled', 'newCode', 'allow', 'onRemote', 'remotePublish']) {
    assert.equal(typeof win.rig.remote[k], 'function', `remote.${k}`);
  }
  assert.equal(typeof win.rig.setUpdateCheck, 'function');
  for (const k of ['plugins', 'garageBandScan',
    'audioUnits', 'deletableSamples', 'usePadFolder']) assert.equal(win.rig[k], undefined, k);
});

test('Settings’ shortcuts reach the app as one list, and a press comes back as a command', async () => {
  const { win, calls, deliver } = page();
  const done = win.rig.setHotkeys({ on: true, keys: { panic: 'Control+Alt+Command+P', nextSong: 'F9' } });
  await flush();
  const c = calls().at(-1);
  assert.equal(c.b.m, 'hotkeysApply');
  assert.deepEqual(c.b.accs, ['F9', 'Control+Alt+Command+P']);
  deliver({ r: c.id, v: { states: ['taken', 'ok'], codes: [1409, 0], held: 1 } });
  const s = await done;
  assert.deepEqual([s.keys.nextSong.state, s.keys.panic.state], ['taken', 'ok']);
  assert.equal(win.__rigShell.hotkey('Control+Alt+Command+P'), 'panic');
  assert.equal(win.__rigShell.hotkey('F9'), null, 'one that isn’t ours does nothing');
});

test('every call the page can make has an answer in ops.cpp', async () => {
  const { win, calls, listeners, html } = page();
  for (const [k, f] of Object.entries(win.rig)) if (typeof f === 'function' && !k.startsWith('on')) f('x', 'y');
  for (const f of listeners.load || []) f();
  for (const f of listeners.DOMContentLoaded || []) f();
  html.dataset.mode = 'light';
  win.toneChanged();
  win.__rig = { store: { pristine: true } };
  win.rig.onMenu(() => {});
  await new Promise((r) => setTimeout(r, 400));
  const asked = new Set(calls().map((c) => c.b.m));
  assert.ok(asked.has('libraryEmpty') && asked.has('windowState') && asked.has('titleBar'), [...asked].join());
  assert.equal(calls().filter((c) => c.b.m === 'titleBar').at(-1).b.dark, false);
  const cpp = fs.readFileSync(path.join(ROOT, 'native/windows/src/shell/ops.cpp'), 'utf8')
    + fs.readFileSync(path.join(ROOT, 'native/windows/src/desk/app_desk.cpp'), 'utf8');
  const remote = fs.readFileSync(path.join(ROOT, 'native/windows/src/remote/remote_shell.cpp'), 'utf8');
  const update = fs.readFileSync(path.join(ROOT, 'native/windows/src/update/update.cpp'), 'utf8');
  const updates = update.slice(update.indexOf('Updates::methods()'), update.indexOf('return m;'));
  const list = remote.slice(remote.indexOf('RemoteShell::methods()'), remote.indexOf('return m;'));
  const have = new Set([...[...cpp.matchAll(/ops_\["(\w+)"\]/g)].map((m) => m[1]),
    ...[...(list + updates).matchAll(/"(\w+)"/g)].map((m) => m[1])]);
  assert.deepEqual([...asked].filter((m) => !have.has(m)), []);
  const table = fs.readFileSync(path.join(ROOT, 'native/windows/README.md'), 'utf8');
  assert.deepEqual([...have].filter((m) => !m.startsWith('selfTest') && !table.includes('`' + m + '`')), [], 'README table');
});

test('updates: the shell’s list of windows- releases, read by the Mac’s checker', () => {
  const { win } = page();
  const core = win.__rigShell.updateCore;
  const rel = (v) => ({ tag_name: v, draft: false, prerelease: false, html_url: `${core.RELEASES_PAGE}/tag/windows-${v}`,
    assets: [{ name: 'Worship-Rig-Windows-x64-setup.exe', browser_download_url: `${core.RELEASES_PAGE}/download/windows-${v}/Worship-Rig-Windows-x64-alpha-setup.exe` }] });
  const o = { currentVersion: '2.9.0-alpha.1', arch: core.buildArch('windows-x64') };
  assert.equal(o.arch, 'windows-x64');
  const r = core.pickRelease([rel('2.9.0-alpha.1'), rel('2.9.0-alpha.2')], o);
  assert.equal(r.latest, '2.9.0-alpha.2');
  assert.equal(r.update, true);
  assert.match(r.downloadUrl, /windows-2\.9\.0-alpha\.2\/Worship-Rig-Windows-x64-alpha-setup\.exe$/);
  assert.equal(core.pickRelease([rel('2.9.0-alpha.1')], o).update, false);
  assert.equal(core.pickRelease([], o).error, 'no-release');
});

test('window.rig.plugins on Windows: every call has an answer in the host or the store', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/js/plugin-host/rig-plugins.js'), 'utf8');
  const { win, calls } = page();
  vm.runInContext(src, vm.isContext(win) ? win : vm.createContext(win));
  for (const [k, f] of Object.entries(win.rig.plugins)) if (!/^(on|hasExport)/.test(k)) f('x', 'y');
  const asked = calls().map((c) => c.b.m).filter((m) => m.startsWith('plugin'));
  const native = (f) => fs.readFileSync(path.join(ROOT, 'native/windows/src/plugins', f), 'utf8');
  const host = native('run/host.cpp');
  const mine = host.slice(host.indexOf('PluginHost::shellMethods()'), host.indexOf('Plugins::methods();'));
  const have = new Set([...(mine + native('store/plugins.cpp')).matchAll(/"(plugin\w+)"/g)].map((m) => m[1]));
  assert.ok(asked.length > 25, asked.join());
  assert.deepEqual([...new Set(asked)].filter((m) => !have.has(m)), []);
});

test('a plugin’s page on Windows: what guard.js takes away stays away, and it says so once', () => {
  const src = fs.readFileSync(path.join(ROOT, 'native/windows/src/plugins/run/page/guard.js'), 'utf8');
  const said = [];
  class Navigator {}
  Object.defineProperty(Navigator.prototype, 'mediaDevices', { get: () => ({}), configurable: true });
  const w = { Navigator, navigator: new Navigator(), RTCPeerConnection: class {}, WebTransport: class {}, speechSynthesis: {},
    chrome: {}, print() {}, rigPluginSeen: (s) => said.push(JSON.parse(s)) };
  w.window = w;
  w.top = w;
  vm.runInNewContext(src.replace('__RIG_WINDOW__', 'false'), w);
  assert.equal(said.length, 1);
  for (const k of ['rtc', 'wt', 'md', 'sp']) assert.equal(said[0][k], 'undefined', k);
  for (const k of ['RTCPeerConnection', 'WebTransport', 'speechSynthesis', 'chrome']) {
    vm.runInContext(`window.${k} = 1; delete window.${k};`, w);
    assert.equal(vm.runInContext(`typeof window.${k}`, w), 'undefined', `${k} came back`);
  }
  assert.equal(vm.runInContext('typeof window.print + typeof window.rigPluginSeen', w), 'undefinedundefined');
});
