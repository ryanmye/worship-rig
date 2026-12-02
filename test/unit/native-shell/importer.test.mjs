// Lane N6b: app/js/native-shell/80-importer.js in a vm the way RigShellScripts injects it, over a fake rigShell: the
// garageBand* members (1.x names and shapes, so settings-import.js mounts unchanged), Mac only and member-gated, the
// argument checks of main.js, progress from Swift (__rigShell.garageBandProgress), a dead importer page
// (__rigShell.garageBandGone) ending the run as importer-host.js ends a dead worker's, garageBandStatus without a
// page, and step 5's rescan when Settings is not listening. The whole flow (Settings › Import over the real importer
// page) is in test/phase2/native-shell/importer.pw.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadShell, fakeHandler, plain } from './fake-shell.mjs';

const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared/RigImporter.swift');
const MEMBERS = ['garageBandScan', 'garageBandImport', 'garageBandCancel', 'garageBandStatus', 'onGarageBandProgress'];
const flush = () => new Promise((r) => setImmediate(r));

const snap = (state, extra = {}) => ({
  state, error: null, startedAt: 1000, finishedAt: null, current: 0, imported: 0, failed: 0, total: 2, format: 'm4a',
  items: [{ key: 'a', name: 'A', state: 'done', done: 3, files: 3, notes: 3 },
    { key: 'b', name: 'B', state: 'converting', done: 1, files: 4 }],
  ...extra,
});

test('importer: the Mac has every 1.x member (preload.js names); the iPad has none', () => {
  const mac = loadShell({ config: { platform: 'macos' } }).win.rig;
  for (const m of MEMBERS) assert.equal(typeof mac[m], 'function', m);
  const ipad = loadShell({ config: { platform: 'ipados' } }).win.rig;
  for (const m of MEMBERS) assert.equal(ipad[m], undefined, m);
  // settings.js mounts the importer on exactly these two (settings.js:1617)
  const src = fs.readFileSync(path.join(ROOT, 'app/js/views/settings.js'), 'utf8');
  assert.match(src, /typeof rig\.garageBandScan === 'function' && typeof rig\.garageBandImport === 'function'/);
});

test('importer: calls and answers keep 1.x\'s shapes; main.js\'s key check before Swift', async () => {
  const handler = fakeHandler({
    garageBandScan: (b) => ({ ok: true, reindex: b.reindex, instruments: [] }),
    garageBandImport: (b) => ({ ok: true, total: b.keys.length }),
    garageBandCancel: () => ({ ok: true }),
    garageBandStatus: () => ({ state: 'idle', items: [], busy: null }),
  });
  const r = loadShell({ handler }).win.rig;
  assert.deepEqual(plain(await r.garageBandScan()), { ok: true, reindex: false, instruments: [] });
  assert.equal((await r.garageBandScan({ reindex: true })).reindex, true);
  assert.equal((await r.garageBandScan({ reindex: 'yes' })).reindex, false, 'only a real true (main.js)');
  assert.deepEqual(plain(await r.garageBandImport(['0123456789abcdef'])), { ok: true, total: 1 });
  for (const bad of ['x', null, [1], ['k'.repeat(65)], Array.from({ length: 1001 }, () => 'k')]) {
    assert.deepEqual(plain(await r.garageBandImport(bad)), { error: 'bad-request' }, JSON.stringify(bad));
  }
  assert.deepEqual(plain(await r.garageBandCancel()), { ok: true });
  assert.deepEqual(plain(await r.garageBandStatus()), { state: 'idle', items: [], busy: null });
  assert.deepEqual(handler.calls.map((c) => c.m), ['garageBandScan', 'garageBandScan', 'garageBandScan',
    'garageBandImport', 'garageBandCancel', 'garageBandStatus'], 'no bad request reached Swift');
  assert.deepEqual(plain(handler.calls[3].keys), ['0123456789abcdef']);
});

test('importer: progress from Swift reaches every listener (JSON or object); unsubscribe; junk is ignored', () => {
  const { win } = loadShell();
  const got = [];
  const off = win.rig.onGarageBandProgress((s) => got.push(s.state));
  win.__rigShell.garageBandProgress(JSON.stringify(snap('importing')));
  win.__rigShell.garageBandProgress(snap('importing'));
  win.__rigShell.garageBandProgress('{not json');
  win.__rigShell.garageBandProgress(JSON.stringify({ state: 'done' })); // no items: not a snapshot
  off();
  win.__rigShell.garageBandProgress(JSON.stringify(snap('importing')));
  assert.deepEqual(got, ['importing', 'importing']);
  assert.equal(typeof win.rig.onGarageBandProgress(null), 'function');
});

test('importer: a dead importer page ends the run as importer-host.js ends a dead worker\'s; status says so',
  async () => {
  const handler = fakeHandler({ garageBandStatus: () => ({ state: 'idle', items: [], busy: null, noPage: true }) });
  const { win } = loadShell({ handler });
  assert.deepEqual(plain(await win.rig.garageBandStatus()), { state: 'idle', items: [], busy: null });
  const got = [];
  win.rig.onGarageBandProgress((s) => got.push(s));
  win.__rigShell.garageBandGone('terminated'); // nothing running: nothing to end
  assert.equal(got.length, 0);
  win.__rigShell.garageBandProgress(JSON.stringify(snap('importing')));
  win.__rigShell.garageBandGone('terminated');
  const end = got.at(-1);
  assert.equal(end.state, 'failed');
  assert.equal(end.error, 'worker-exit');
  assert.deepEqual(plain(end.items.map((i) => i.state)), ['done', 'failed']);
  assert.deepEqual([end.imported, end.failed], [1, 1]);
  assert.ok(end.finishedAt > 0);
  const st = plain(await win.rig.garageBandStatus());
  assert.equal(st.state, 'failed');
  assert.equal(st.busy, null);
  // stopping when it died: cancelled, as importer-host.js's onExit with job.cancelling
  win.__rigShell.garageBandProgress(JSON.stringify(snap('importing', { startedAt: 2000, cancelling: true })));
  win.__rigShell.garageBandGone('terminated');
  assert.equal(got.at(-1).state, 'cancelled');
  assert.equal(got.at(-1).error, null);
  assert.deepEqual(plain(got.at(-1).items.map((i) => i.state)), ['done', 'cancelled']);
  });

test('importer step 5: a run that installed something is rescanned once; by Settings when it listens', async () => {
  const menus = [];
  const { win } = loadShell();
  win.rig.onMenu((id) => menus.push(id));
  // nobody listens for progress (no Settings mounted): the controller's Rescan, once per run
  win.__rigShell.garageBandProgress(JSON.stringify(snap('done', { imported: 1 })));
  win.__rigShell.garageBandProgress(JSON.stringify(snap('done', { imported: 1 })));
  win.__rigShell.garageBandProgress(JSON.stringify(snap('done', { imported: 0, startedAt: 5 })));
  assert.deepEqual(menus, ['rescanUserSamples']);
  // Settings listening: its own autoRescan does it (settings-import.js), not this file
  const off = win.rig.onGarageBandProgress(() => {});
  win.__rigShell.garageBandProgress(JSON.stringify(snap('cancelled', { imported: 1, startedAt: 7 })));
  assert.deepEqual(menus, ['rescanUserSamples']);
  off();
  await flush();
});

test('importer: RigImporter.swift declares exactly the methods this file calls', () => {
  const swift = fs.readFileSync(SWIFT, 'utf8');
  const m = /let methods: \[String\] = \[([^\]]*)\]/.exec(swift);
  assert.ok(m, 'RigImporter declares its methods');
  const declared = [...m[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(declared, MEMBERS.filter((x) => x !== 'onGarageBandProgress').sort());
  const js = fs.readFileSync(path.join(ROOT, 'app/js/native-shell/80-importer.js'), 'utf8');
  for (const fn of ['garageBandProgress', 'garageBandGone']) {
    assert.ok(js.includes(`shell.${fn} = function`), fn);
    assert.ok(swift.includes(`s.${fn}(`), `Swift calls __rigShell.${fn}`);
  }
});
