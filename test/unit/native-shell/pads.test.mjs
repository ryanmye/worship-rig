// Lane N4: app/js/native-shell/55-pads.js in a vm the way RigShellScripts injects it, over a fake rigShell: the My Pads
// members (1.x names, so Settings / Perform / the v6 drone views / the controller use them unchanged), their call and
// answer shapes, the Mac-only usePadFolder (D53), and the gates the views and the controller read: each one follows the
// member, never isElectron. The views' and controller's behaviour with these members is in
// test/phase2/native-shell (the real app) and test/phase2/migration-1x/device-settings.test.mjs (D11 / D53).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadShell, fakeHandler, plain } from './fake-shell.mjs';
import { createController } from '../../../app/js/controller.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { fakeEngine, fakeTimers, fakeDoc, tick } from '../../phase1/shell/helpers.mjs';

const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared/RigPads.swift');
const LIST = [{ name: 'C Pad.wav', path: 'C Pad.wav' }, { name: 'Am pad Ü.wav', path: 'Minor Ü/Am pad Ü.wav' }];

test('pads: choosePadFolder / listPads on both platforms, usePadFolder on the Mac only', () => {
  const mac = loadShell({ config: { platform: 'macos' } }).win.rig;
  for (const m of ['choosePadFolder', 'listPads', 'usePadFolder']) assert.equal(typeof mac[m], 'function', m);
  const ipad = loadShell({ config: { platform: 'ipados' } }).win.rig;
  for (const m of ['choosePadFolder', 'listPads']) assert.equal(typeof ipad[m], 'function', m);
  assert.equal(ipad.usePadFolder, undefined, 'the iPad cannot open a path it was not given by the picker');
});

test('pads: the answers keep 1.x\'s shapes (null on cancel; the listing parsed from the shell\'s JSON text)', async () => {
  let pick = { path: '/Volumes/Rig/Pads', name: 'Pads' };
  let listing = JSON.stringify(LIST);
  const handler = fakeHandler({
    choosePadFolder: () => pick,
    listPads: () => (listing === null ? { error: 'shell gone' } : { json: listing }),
    usePadFolder: (b) => (b.path === '/Volumes/Rig/Pads' ? { path: b.path, name: 'Pads' } : { error: 'missing' }),
  });
  const r = loadShell({ handler }).win.rig;
  assert.deepEqual(plain(await r.choosePadFolder()), { path: '/Volumes/Rig/Pads', name: 'Pads' });
  pick = { canceled: true };
  assert.equal(await r.choosePadFolder(), null, 'cancel = null, as Electron');
  pick = { error: 'busy' };
  assert.deepEqual(plain(await r.choosePadFolder()), { error: 'busy' });
  assert.deepEqual(plain(await r.listPads()), LIST);
  listing = '{"error":"missing"}';
  assert.deepEqual(plain(await r.listPads()), { error: 'missing' });
  listing = '[]';
  assert.deepEqual(plain(await r.listPads()), []);
  listing = '[{"name":';
  assert.deepEqual(plain(await r.listPads()), { error: 'bad listing' });
  listing = null;
  assert.deepEqual(plain(await r.listPads()), { error: 'shell gone' });
  assert.deepEqual(plain(await r.usePadFolder('/Volumes/Rig/Pads')), { path: '/Volumes/Rig/Pads', name: 'Pads' });
  assert.deepEqual(plain(await r.usePadFolder(null)), { error: 'missing' });
  assert.deepEqual(handler.calls.map((c) => c.m), ['choosePadFolder', 'choosePadFolder', 'choosePadFolder',
    'listPads', 'listPads', 'listPads', 'listPads', 'listPads', 'usePadFolder', 'usePadFolder']);
  assert.deepEqual(handler.calls.slice(-2).map((c) => c.path), ['/Volumes/Rig/Pads', '']);
  // no handler at all (a page outside the app's web view): {error}, never a rejection
  const none = loadShell({ handler: null }).win.rig;
  assert.deepEqual(plain(await none.listPads()), { error: 'shell unavailable' });
  assert.deepEqual(plain(await none.choosePadFolder()), { error: 'shell unavailable' });
});

test('pads: injected twice keeps the first members; a foreign window.rig gets none', () => {
  const s = loadShell();
  const first = s.win.rig.listPads;
  s.run();
  assert.equal(s.win.rig.listPads, first);
  const foreign = loadShell({ pre: (w) => { w.rig = { isElectron: true }; } }).win.rig;
  assert.equal(foreign.listPads, undefined);
  assert.equal(foreign.choosePadFolder, undefined);
});

test('Swift RigPads: declares the methods; keeps the folder (UserDefaults / bookmark) and hands it to the core', () => {
  const swift = fs.readFileSync(SWIFT, 'utf8');
  const m = swift.match(/let methods(?:: \[String\])? = \[([^\]]*)\]/);
  assert.ok(m, 'RigPads declares its methods');
  assert.deepEqual([...m[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]).sort(),
    ['choosePadFolder', 'listPads', 'usePadFolder']);
  assert.match(swift, /rig_set_paths\(e, nil, url\.path\)/, 'the pad folder goes to the core (pads_dir)');
  assert.match(swift, /rig_hostkit_list_pads\(/);
  assert.match(swift, /RIG_PADS_DIR/);
  assert.match(swift, /NSOpenPanel/);
  assert.match(swift, /canChooseDirectories = true/);
  assert.match(swift, /forOpeningContentTypes: \[UTType\.folder\]/);
  assert.match(swift, /startAccessingSecurityScopedResource/);
  assert.match(swift, /bookmarkDataIsStale/);
  // the scope is never closed for the folder in use (the core decodes pads on its own threads, any time)
  const stops = [...swift.matchAll(/stopAccessingSecurityScopedResource\(\)/g)].length;
  assert.equal(stops, 2, 'closed only for a replaced folder and a failed bookmark');
  const host = fs.readFileSync(path.join(ROOT, 'native/apple/Sources/Shared/RigHost.swift'), 'utf8');
  assert.match(host, /router\.register\(padsHandler\)/);
  assert.match(host, /createEngine\(\)\n\s+pads\.restore\(\)/, 'restored right after the engine exists');
  assert.match(host, /infoHandler\.padsRoot = /, 'getInfo().padsRoot follows RigPads');
});

// ================================================================================================ the gates
/** A controller over a native-shell window.rig with the given members (no isElectron anywhere). */
async function controllerWith(rig) {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
  const engine = fakeEngine();
  const ctl = createController({ store, engine, midi: null, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig, timers: fakeTimers(), now: () => 0, locks: null, heartbeat: false, indexedDB: null });
  const warns = [];
  ctl.addEventListener('warn', (e) => warns.push(e.detail.message));
  const pads = [];
  ctl.addEventListener('pads', (e) => pads.push(e.detail));
  await ctl.start();
  await tick();
  return { store, engine, ctl, warns, pads };
}

test('controller: with the native members it lists at start and attaches {name, path} entries (no url)', async () => {
  let listing = LIST;
  const rig = { isElectron: false, shell: 'native', platform: 'macos', choosePadFolder: async () => null,
    listPads: async () => listing };
  const { engine, ctl, warns, pads } = await controllerWith(rig);
  const attached = engine.calls.filter((c) => c[0] === 'drone.attachFiles');
  assert.equal(attached.length, 1, 'start-up listed the shell\'s folder (as Electron does)');
  assert.deepEqual(plain(attached[0][1]), LIST, 'path-only entries are kept: the core opens <folder>/<path>');
  assert.deepEqual(pads.map((p) => [p.count, p.total]), [[2, 2]]);
  // Rescan with the drive unplugged: the "missing" warning, nothing attached
  listing = { error: 'missing' };
  assert.deepEqual(plain(await ctl.reloadPads()), { error: 'missing' });
  assert.ok(warns.some((w) => /Pad folder not found — is the drive plugged in\?/.test(w)), warns.join(' | '));
  ctl.dispose?.();
});

test('controller: without the members (Chrome, a native build before N4) it never lists', async () => {
  const rig = { isElectron: false, shell: 'native', platform: 'macos' };
  const { engine, ctl } = await controllerWith(rig);
  assert.equal(engine.calls.filter((c) => c[0] === 'drone.attachFiles').length, 0);
  assert.equal(await ctl.reloadPads(), null);
  ctl.dispose?.();
});

test('views: every pad gate reads a member (choosePadFolder / listPads), none reads isElectron alone', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, 'app/js', f), 'utf8');
  const settings = read('views/settings.js');
  assert.match(settings,
    /const canPadFolder = isElectron \|\| \(nativeShell && typeof rig\.choosePadFolder === 'function'\);/);
  for (const f of ['views/perform.js', 'views/v6/edit/drone.js', 'views/v6/sidebar/drone.js']) {
    assert.match(read(f), /rig\.isElectron \|\| \(rig\.shell === 'native' && typeof rig\.listPads === 'function'\)/,
      f);
  }
  const ctl = read('controller.js');
  assert.match(ctl, /if \(rig && typeof rig\.listPads === 'function'\) await reloadPads\(\)/);
  assert.match(ctl, /typeof rig\.usePadFolder === 'function'/);
});
