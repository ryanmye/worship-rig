// AUTOUPDATE (2.0.2): one-click update in the Mac app.
//   - the installer's pure Swift (RigUpdateInstall.swift) through its unit tests (tools/update/swift-unit.sh; macOS
//     only): versions, SHA256SUMS, release picking, location / translocation, bundle checks, quarantine
//   - the swap helper (RigUpdateHelper.script, read from the Swift source) run by /bin/sh against fake .app folders:
//     waits for the pid, swaps, deletes the backup only after success, rolls back, relaunches, gives up cleanly
//   - the toast rule (app/js/shared/update-toast.js)
//   - the Swift wiring, read as text: the page passes nothing, quit goes through the normal path, the self-test
//     never installs, the helper is started before the quit and stopped when the quit is cancelled
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT } from './fake-shell.mjs';
import { updateToastFor, UPDATE_TOAST_WINDOW_MS } from '../../../app/js/shared/update-toast.js';

const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared');
const swift = (f) => fs.readFileSync(path.join(SWIFT, f), 'utf8');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

/** RigUpdateHelper.script: the body of `static let script = #"""…"""#`, dedented by its closing delimiter. */
function helperScript() {
  const m = /static let script = #"""\n([\s\S]*?)\n( *)"""#/.exec(swift('RigUpdateInstall.swift'));
  assert.ok(m, 'RigUpdateHelper.script not found');
  return m[1].split('\n').map((l) => l.slice(m[2].length)).join('\n') + '\n';
}

let unitOut = null;
test('swift unit: versions, sums, release, location, bundle, quarantine (RigUpdateInstall.swift)',
  { skip: hasSwift ? false : 'needs swiftc (macOS)', timeout: 300000 }, () => {
    unitOut = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-update-unit-'));
    const r = spawnSync('bash', [path.join(ROOT, 'tools/update/swift-unit.sh'), '--out', unitOut],
      { encoding: 'utf8' });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /^ok \d+/m);
    // the binary's helper text is the one this file runs
    const p = spawnSync(path.join(unitOut, 'update-unit'), ['--print-helper'], { encoding: 'utf8' });
    assert.equal(p.stdout, helperScript().replace(/\n$/, ''));
    fs.rmSync(unitOut, { recursive: true, force: true });
  });

// ---- the helper on fake apps

const SCRIPT = helperScript();

/** A scratch layout: Applications/Worship Rig.app (old), work/unzipped/Worship Rig.app (new), a fake `open`. */
function layout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-swap-'));
  const apps = path.join(dir, 'Applications');
  const app = path.join(apps, 'Worship Rig.app');
  const work = path.join(dir, 'work');
  const neu = path.join(work, 'unzipped', 'Worship Rig.app');
  for (const [a, v] of [[app, 'old'], [neu, 'new']]) {
    fs.mkdirSync(path.join(a, 'Contents/MacOS'), { recursive: true });
    fs.writeFileSync(path.join(a, 'Contents/MacOS/Worship Rig'), v);
  }
  const script = path.join(work, 'rig-update.sh');
  fs.writeFileSync(script, SCRIPT);
  const opened = path.join(dir, 'opened.txt');
  const opener = path.join(dir, 'fake-open.sh');
  fs.writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`, { mode: 0o755 });
  const result = path.join(dir, 'support', 'update-result.txt');
  fs.mkdirSync(path.dirname(result));
  const backup = path.join(apps, '.Worship Rig.app.rig-update-old');
  const which = () => (fs.existsSync(path.join(app, 'Contents/MacOS/Worship Rig'))
    ? fs.readFileSync(path.join(app, 'Contents/MacOS/Worship Rig'), 'utf8') : null);
  const res = () => (fs.existsSync(result) ? fs.readFileSync(result, 'utf8').trim() : null);
  const opens = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n') : []);
  const args = (pid) => [script, String(pid), app, neu, backup, work, result];
  const cleanup = () => {
    spawnSync('chmod', ['-R', 'u+w', dir]);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, apps, app, neu, work, backup, opener, which, res, opens, args, cleanup };
}

/** Runs the helper; resolves {code, out}. */
function runHelper(L, pid, env = {}) {
  return new Promise((resolve) => {
    const p = spawn('/bin/sh', L.args(pid), { env: { PATH: '/usr/bin:/bin', RIG_SWAP_OPEN: L.opener, ...env } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
  });
}
const sleeper = (s) => spawn('/bin/sleep', [String(s)]);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('helper: waits for the app to quit, then swaps, deletes the backup and the work dir, relaunches', async () => {
  const L = layout();
  try {
    const app = sleeper(1);
    const run = runHelper(L, app.pid);
    await pause(400);
    assert.equal(L.which(), 'old', 'nothing moves while the app runs');
    const r = await run;
    assert.equal(r.code, 0, r.out);
    assert.equal(L.which(), 'new');
    assert.equal(fs.existsSync(L.backup), false, 'backup deleted after success');
    assert.equal(fs.existsSync(L.work), false, 'work dir deleted');
    assert.equal(L.res(), 'ok');
    assert.deepEqual(L.opens(), [L.app], 'relaunched the app at its place');
    assert.deepEqual(fs.readdirSync(L.apps), ['Worship Rig.app'], 'nothing else left beside the app');
  } finally { L.cleanup(); }
});

test('helper: the new app cannot go into place → the old one is put back and relaunched', async () => {
  const L = layout();
  try {
    // the unzip folder is read-only: the rename out of it fails (EACCES), as any failed move would
    fs.chmodSync(path.dirname(L.neu), 0o555);
    const done = sleeper(0.1);
    await new Promise((r) => done.on('close', r));
    const r = await runHelper(L, done.pid);
    assert.equal(r.code, 5, r.out);
    assert.equal(L.which(), 'old', 'old app back in place');
    assert.equal(fs.existsSync(L.backup), false, 'the backup became the app again');
    assert.match(L.res(), /^rolled-back /);
    assert.deepEqual(L.opens(), [L.app], 'the old app relaunched');
  } finally { L.cleanup(); }
});

test('helper: a new app that is not a bundle → nothing moves; the old app relaunches', async () => {
  const L = layout();
  try {
    fs.rmSync(path.join(L.neu, 'Contents/MacOS'), { recursive: true });
    const r = await runHelper(L, 999999);
    assert.equal(r.code, 4, r.out);
    assert.equal(L.which(), 'old');
    assert.match(L.res(), /^aborted the new app is missing/);
    assert.deepEqual(L.opens(), [L.app]);
    assert.equal(fs.existsSync(L.work), false);
  } finally { L.cleanup(); }
});

test('helper: an app that never quits → gives up, changes nothing, opens nothing', async () => {
  const L = layout();
  const app = sleeper(30);
  try {
    const r = await runHelper(L, app.pid, { RIG_SWAP_WAIT: '1' });
    assert.equal(r.code, 3, r.out);
    assert.equal(L.which(), 'old');
    assert.equal(L.res(), 'aborted the app did not quit');
    assert.deepEqual(L.opens(), [], 'the running app is not opened again');
    assert.equal(fs.existsSync(L.work), false, 'the download is cleaned up');
  } finally {
    app.kill();
    L.cleanup();
  }
});

test('helper: a backup left by an earlier run is cleared first; bad arguments touch nothing', async () => {
  const L = layout();
  try {
    fs.mkdirSync(path.join(L.backup, 'Contents'), { recursive: true });
    const r = await runHelper(L, 999999);
    assert.equal(r.code, 0, r.out);
    assert.equal(L.which(), 'new');
    assert.equal(fs.existsSync(L.backup), false);
  } finally { L.cleanup(); }
  const M = layout();
  try {
    for (const bad of [
      ['relative', 'x'], // a relative path
      ['notapp', M.dir], // not an .app
    ]) {
      const a = M.args(999999);
      if (bad[0] === 'relative') a[5] = 'work';
      else a[2] = bad[1];
      const r = spawnSync('/bin/sh', a, { env: { PATH: '/usr/bin:/bin', RIG_SWAP_OPEN: M.opener }, encoding: 'utf8' });
      assert.equal(r.status, 2, `${bad[0]}: ${r.stdout}`);
    }
    const p = M.args('12x');
    assert.equal(spawnSync('/bin/sh', p, { env: { PATH: '/usr/bin:/bin' } }).status, 2, 'bad pid');
    assert.equal(M.which(), 'old');
    assert.equal(fs.existsSync(M.work), true, 'nothing deleted');
    assert.deepEqual(M.opens(), []);
  } finally { M.cleanup(); }
});

// ---- the toast rule

test('updateToastFor: once per version, only soon after launch, never locked, only when one click can install', () => {
  const up = { state: 'update', latest: '2.0.3', current: '2.0.2', install: { can: true, state: 'idle' } };
  const o = { sinceLaunchMs: 30000 };
  assert.deepEqual(updateToastFor(up, o), { kind: 'update', text: 'Version 2.0.3 is available.', version: '2.0.3' });
  assert.equal(updateToastFor(up, { ...o, toastedVersion: '2.0.3' }), null, 'once per version');
  assert.equal(updateToastFor(up, { ...o, locked: true }), null, 'never while locked for the service');
  assert.equal(updateToastFor(up, { sinceLaunchMs: UPDATE_TOAST_WINDOW_MS + 1 }), null, 'not mid-set');
  assert.equal(updateToastFor(up, {}), null, 'unknown launch time: no toast');
  assert.equal(updateToastFor({ ...up, install: { can: false, reason: 'read-only' } }, o), null, 'download only');
  assert.equal(updateToastFor({ ...up, install: { can: true, state: 'downloading' } }, o), null, 'already working');
  assert.equal(updateToastFor({ ...up, state: 'latest' }, o), null);
  const ok = { state: 'latest', current: '2.0.3', install: { last: { result: 'ok' } } };
  assert.deepEqual(updateToastFor(ok, {}), { kind: 'updated', text: 'Updated to version 2.0.3.' });
  assert.equal(updateToastFor(ok, { toastedLast: true }), null);
  assert.equal(updateToastFor({ ...ok, install: { last: { result: 'rolled-back' } } }, {}).kind, 'failed');
  assert.equal(updateToastFor(null, o), null);
});

// ---- the Swift wiring, read as text

test('Swift: the page passes nothing; checks in order; helper before quit; cancelled quit stops it', () => {
  const s = swift('RigUpdate.swift');
  const inst = s.slice(s.indexOf('// MARK: one-click install'), s.indexOf('// MARK: opening'));
  assert.ok(inst.length > 1000, 'the install section');
  assert.match(s, /case "updateInstall":\n {12}reply\(startInstall\(\), nil\)/, 'no body passed to the installer');
  assert.ok(!/body\[/.test(inst), 'the installer reads nothing from the message body');
  assert.match(inst, /RigUpdateRelease\.pick\(data, current: Self\.currentVersion, arch: \.current,\s+downloadBase: Self\.downloadBase\)/);
  // checks, in order: checksum, unzip without quarantine, one app, quarantine stripped, bundle validated
  const chk = inst.slice(inst.indexOf('static func check('), inst.indexOf('private func restart('));
  const order = ['RigUpdateSums.verify', '"--noqtn"', 'RigUpdateBundle.find', 'RigUpdateQuarantine.strip',
    'RigUpdateQuarantine.anyLeft', 'RigUpdateBundle.validate'].map((k) => chk.indexOf(k));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), `order ${order}`);
  // the location check comes before anything is fetched
  const start = inst.slice(inst.indexOf('func startInstall()'), inst.indexOf('private func releaseList('));
  assert.ok(start.indexOf('installVerdict()') < start.indexOf('releaseList'));
  // same volume as the app: the helper's moves are renames
  assert.match(inst, /\.itemReplacementDirectory, in: \.userDomainMask,\s+appropriateFor: Self\.appURL/);
  // the helper starts before the quit; the quit is the normal one (recording question, backup)
  const rs = inst.slice(inst.indexOf('private func restart('), inst.indexOf('private func quitWasCancelled'));
  assert.ok(rs.indexOf('try p.run()') < rs.indexOf('NSApp.terminate(nil)'));
  assert.match(rs, /RigAppDelegate\.quitCancelled = /);
  // the e2e run hung when terminate(_:) ran inside a main-queue block (the quit path replies from main-queue blocks)
  assert.match(rs, /Timer\.scheduledTimer\(withTimeInterval: 0\.6, repeats: false\) \{ _ in NSApp\.terminate\(nil\) \}/);
  assert.ok(!/DispatchQueue\.main\.async[^\n]*NSApp\.terminate/.test(s), 'never terminate from a main-queue block');
  assert.match(rs, /"RIG_SWAP_WAIT": String\(Self\.helperWaitSeconds\)/);
  assert.ok(!/RIG_SWAP_OPEN/.test(s), 'the app never overrides the opener');
  const del = swift('RigAppDelegate.swift');
  assert.match(del, /if !outcome\.proceed \{ Self\.quitCancelled\?\(\) \}/);
  assert.match(inst, /if let h = helper, h\.isRunning \{ h\.terminate\(\) \}/);
  // the self-test never installs; the test-only overrides are gated like RIG_UPDATE_FEED
  assert.match(swift('RigHost.swift'), /updateHandler\.installsSelf = false/);
  assert.match(inst, /guard supported, installsSelf else \{ return "unsupported" \}/);
  assert.match(inst, /guard feedAllowed, let s = ProcessInfo\.processInfo\.environment\["RIG_UPDATE_DOWNLOAD_BASE"\]/);
  assert.match(inst, /guard !autoInstallArmed, Self\.feedAllowed, !RigSelfTest\.requested,/);
  // downloads: redirects only to GitHub's hosts over https (or the test base's own origin). PLUGINS21 moved the
  // downloader and RigDownloadHosts to RigUpdateInstall.swift (the plugin catalogue reuses them)
  const dl = swift('RigUpdateInstall.swift');
  assert.match(dl, /host == "github\.com"\s+\|\| \(host\.hasSuffix\("\.githubusercontent\.com"\) && host\.count > /);
  assert.match(dl, /guard status == 200 else/);
  assert.match(s, /RigUpdateDownloader\(base: Self\.downloadBase/);
  // where user data lives: not in the bundle (WKWebView's default store and UserDefaults are keyed by bundle id)
  const host = swift('RigHost.swift');
  assert.ok(!/websiteDataStore = WKWebsiteDataStore\(forIdentifier/.test(host));
  assert.match(swift('RigPaths.swift'), /applicationSupportDirectory/);
});

test('settings-mac: Update and restart, progress, plain failures, Download as the fallback', () => {
  const mac = fs.readFileSync(path.join(ROOT, 'app/js/views/settings-mac.js'), 'utf8');
  assert.match(mac, /btn\('Update and restart'/);
  assert.match(mac, /label: 'Check for updates automatically'/);
  assert.match(mac, /download\.hidden = !update \|\| working \|\| \(canInstall && !failed\);/);
  for (const k of ['offline', 'download', 'checksum', 'bundle', 'quit-cancelled']) {
    assert.ok(mac.includes(`${/-/.test(k) ? `'${k}'` : k}: '`), k);
  }
  for (const k of ['translocated', "'read-only'", "'not-writable'"]) assert.match(mac, new RegExp(`${k}: (os\\()?'`), k);
});
