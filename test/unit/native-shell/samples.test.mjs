// Lane N2: app/js/native-shell/50-samples.js in a vm the way RigShellScripts injects it, over a fake rigShell: the
// My Samples and folder members (1.x names, so Settings / the controller use them unchanged), their call shapes,
// the Mac-only revealFile, and the Swift side's README.txt text and method list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { ROOT, loadShell, fakeHandler, plain } from './fake-shell.mjs';

const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared/RigSamples.swift');
const MEMBERS = ['userSamplesDir', 'rescanUserSamples', 'openUserSamplesFolder', 'openFolder', 'openDoc'];

test('samples: the members exist on the Mac (revealFile too) and on the iPad (no revealFile)', () => {
  const mac = loadShell({ config: { platform: 'macos' } }).win.rig;
  for (const m of [...MEMBERS, 'revealFile']) assert.equal(typeof mac[m], 'function', m);
  const ipad = loadShell({ config: { platform: 'ipados' } }).win.rig;
  for (const m of MEMBERS) assert.equal(typeof ipad[m], 'function', m);
  assert.equal(ipad.revealFile, undefined, 'the iPad has no Finder to reveal in');
});

test('samples: each member posts its method with string arguments and returns the shell\'s answer', async () => {
  const answer = {
    userSamplesDir: () => ({ path: '/Users/r/Music/Worship Rig/Samples', exists: true, roots: ['/x'] }),
    rescanUserSamples: () => ({ count: 1, instruments: [{ id: 'k', name: 'K', pack: 'P' }], packs: [], roots: [],
      errors: [] }),
    openUserSamplesFolder: () => ({ ok: true, path: '/p' }),
    openFolder: (b) => (b.kind === 'pads' ? { error: 'no folder' } : { ok: true }),
    revealFile: (b) => (b.path.startsWith('/rec/') ? { ok: true } : { error: 'not allowed' }),
    openDoc: (b) => (/^[a-z0-9-]{1,64}$/.test(b.name) ? { ok: true } : { error: 'unknown doc' }),
  };
  const handler = fakeHandler(answer);
  const { win } = loadShell({ handler });
  const r = win.rig;
  assert.deepEqual(plain(await r.userSamplesDir()), answer.userSamplesDir());
  assert.equal((await r.rescanUserSamples()).count, 1);
  assert.deepEqual(plain(await r.openUserSamplesFolder()), { ok: true, path: '/p' });
  assert.deepEqual(plain(await r.openFolder('backups')), { ok: true });
  assert.deepEqual(plain(await r.openFolder('pads')), { error: 'no folder' });
  assert.deepEqual(plain(await r.openFolder()), { ok: true });
  assert.deepEqual(plain(await r.revealFile('/rec/take.wav')), { ok: true });
  assert.deepEqual(plain(await r.revealFile(null)), { error: 'not allowed' });
  assert.deepEqual(plain(await r.openDoc('garageband-import')), { ok: true });
  assert.deepEqual(plain(await r.openDoc('../README')), { error: 'unknown doc' });
  assert.deepEqual(handler.calls, [
    { m: 'userSamplesDir' }, { m: 'rescanUserSamples' }, { m: 'openUserSamplesFolder' },
    { kind: 'backups', m: 'openFolder' }, { kind: 'pads', m: 'openFolder' }, { kind: '', m: 'openFolder' },
    { path: '/rec/take.wav', m: 'revealFile' }, { path: '', m: 'revealFile' },
    { name: 'garageband-import', m: 'openDoc' }, { name: '../README', m: 'openDoc' },
  ]);
});

test('samples: a shell error comes back as {error} (never a rejection), as the controller expects', async () => {
  const { win } = loadShell({ handlers: { rescanUserSamples: () => { throw new Error('scan failed'); } } });
  assert.deepEqual(plain(await win.rig.rescanUserSamples()), { error: 'scan failed' });
  const none = loadShell({ handler: null }).win.rig;
  assert.deepEqual(plain(await none.openUserSamplesFolder()), { error: 'shell unavailable' });
});

test('samples: injected twice keeps the first members; a foreign window.rig gets none', () => {
  const s = loadShell();
  const first = s.win.rig.rescanUserSamples;
  s.run();
  assert.equal(s.win.rig.rescanUserSamples, first);
  const foreign = loadShell({ pre: (w) => { w.rig = { isElectron: true }; } }).win.rig;
  assert.equal(foreign.rescanUserSamples, undefined);
});

test('Swift RigSamples: declares every method; README.txt is 1.x\'s text adapted to the app', () => {
  const swift = fs.readFileSync(SWIFT, 'utf8');
  const m = swift.match(/let methods(?:: \[String\])? = \[([^\]]*)\]/);
  assert.ok(m, 'RigSamples declares its methods');
  const declared = [...m[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(declared, [...MEMBERS, 'revealFile', 'deletableSamples', 'trashUserSamples'].sort());
  // the README the folder gets the first time it is opened (main.js USER_SAMPLES_README, minus the 1.x-only lines)
  assert.match(swift, /Worship Rig — My Samples/);
  assert.match(swift, /<pack>\/manifest\.json/);
  assert.match(swift, /never share them or add them to the app/);
  // S6: revealFile only inside the app's own folders; openDoc's name rule
  assert.match(swift, /\^\[a-z0-9-\]\{1,64\}\$/);
  assert.match(swift, /recordingsDir/);
  assert.match(swift, /backupsDir/);
});

// n2-skeptic F2: the late launch scan's request waits for the controller's onMenu hook (menuReady), so a scan that
// lands while the page is still booting is not dropped by __rigShell.menu (which has nobody to call yet).
test('Swift RigSamples.lateRescanJS: waits for menuReady, then sends rescanUserSamples once', async () => {
  const swift = fs.readFileSync(SWIFT, 'utf8');
  const m = swift.match(/static let lateRescanJS = """\n([\s\S]*?)\n\s*"""/);
  assert.ok(m, 'RigSamples.lateRescanJS');
  const js = m[1].replace(/^ {4}/gm, '');
  const s = loadShell({ config: { platform: 'macos' } });
  const timers = [];
  s.win.setTimeout = (fn) => timers.push(fn);
  vm.runInContext(js, vm.createContext(s.win));
  assert.equal(timers.length, 1, 'not ready yet: it polls');
  timers.shift()();
  const got = [];
  s.win.rig.onMenu((id) => got.push(id));
  timers.shift()();
  assert.deepEqual(got, ['rescanUserSamples']);
  assert.equal(timers.length, 0, 'sent once, then stops');
  // the page never gets ready: it gives up after 120 tries
  const t = loadShell();
  let n = 0;
  t.win.setTimeout = (fn) => { n += 1; fn(); };
  vm.runInContext(js, vm.createContext(t.win));
  assert.equal(n, 120);
});

test('Swift RigSamples.openDoc: the name is checked byte by byte (ICU `$` allows a final new-line)', () => {
  const swift = fs.readFileSync(SWIFT, 'utf8');
  assert.doesNotMatch(swift, /range\(of: "\^\[a-z0-9-\]/, 'no NSRegularExpression for the doc name');
  assert.match(swift, /\(1\.\.\.64\)\.contains\(name\.utf8\.count\)/);
});

// Lane DELSOUNDS: Settings › Sounds & Samples › Delete sounds. Mac only; ids only (strings), never paths in a shape the
// shell would read as one; the answer is hostkit's JSON text, parsed here.
test('samples: deletableSamples / trashUserSamples: Mac only, ids only, the answer parsed', async () => {
  const ipad = loadShell({ config: { platform: 'ipados' } }).win.rig;
  assert.equal(ipad.deletableSamples, undefined, 'Mac only (R9)');
  assert.equal(ipad.trashUserSamples, undefined, 'Mac only (R9)');
  const list = { instruments: [{ id: 'user:sk-a', name: 'A \u00dc', pack: 'sunday-keys-pad', alone: true,
    blocked: null }], packs: [] };
  const handler = fakeHandler({
    deletableSamples: () => ({ json: JSON.stringify(list) }),
    trashUserSamples: (b) => ({ json: JSON.stringify({ ok: true, trashed: b.ids.map((id) => ({ id })), refused: [],
      errors: [] }) }),
  });
  const r = loadShell({ handler, config: { platform: 'macos' } }).win.rig;
  assert.deepEqual(plain(await r.deletableSamples()), list);
  const got = plain(await r.trashUserSamples(['user:sk-a', 7, null, '', { path: '/' }, 'user:sk-b']));
  assert.deepEqual(got.trashed, [{ id: 'user:sk-a' }, { id: 'user:sk-b' }]);
  assert.deepEqual(plain(await r.trashUserSamples('user:sk-a')).trashed, [], 'not an array: nothing asked');
  assert.deepEqual(handler.calls, [
    { m: 'deletableSamples' },
    { ids: ['user:sk-a', 'user:sk-b'], m: 'trashUserSamples' },
    { ids: [], m: 'trashUserSamples' },
  ]);
  const bad = loadShell({
    handlers: { deletableSamples: () => ({ json: '{' }), trashUserSamples: () => ({ error: 'x' }) },
    config: { platform: 'macos' } }).win.rig;
  assert.deepEqual(plain(await bad.deletableSamples()), { error: 'bad answer' });
  assert.deepEqual(plain(await bad.trashUserSamples(['user:a'])), { error: 'x' });
});

test('Swift RigSamples: the delete goes through trashItem (or the self-test\'s temp Trash), never a removal', () => {
  const swift = fs.readFileSync(SWIFT, 'utf8');
  const at = swift.indexOf('static let trashC');
  const body = swift.slice(at, swift.indexOf('#endif', at));
  assert.match(body, /FileManager\.default\.trashItem\(at: url/);
  assert.match(body, /RigPaths\.overrideRoot/);
  assert.doesNotMatch(body, /removeItem|unlink|rmdir/);
  assert.match(swift, /rig_hostkit_trash_samples\(roots, /);
  assert.match(swift, /bundleURL\.path, RigPaths\.appDir\.path/, 'the app is protected');
  assert.match(swift, /host\?\.pads\.root/, 'the pad folder is protected');
});
