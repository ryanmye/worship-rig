// AUTOUPDATE (2.0.2): one-click update in the Mac app.
//   - the installer's pure Swift (RigUpdateInstall.swift) through its unit tests (tools/update/swift-unit.sh; macOS
//     only): versions, SHA256SUMS, release picking, location / translocation, bundle checks, quarantine
//   - the swap helper (RigUpdateHelper.script, read from the Swift source) run by /bin/sh against fake .app folders:
//     waits for the pid, swaps, deletes the backup only after success, rolls back, relaunches, gives up cleanly
//   - only what changed is downloaded (2.14.2, lane DELTA: RigUpdateDelta.swift, tools/release/app-list.mjs): a small app from an
//     older one and a zip on servers that give parts, don't, lie, change or drop the line; lists that lie
//   - the toast rule (app/js/shared/update-toast.js)
//   - the Swift wiring, read as text: the page passes nothing, quit goes through the normal path, the self-test
//     never installs, the helper is started before the quit and stopped when the quit is cancelled
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { ROOT } from './fake-shell.mjs';
import { appList } from '../../../tools/release/app-list.mjs';
import { zipServer } from '../plugins/lib/zip-server.mjs';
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
  });
after(() => { if (unitOut) fs.rmSync(unitOut, { recursive: true, force: true }); });

// ---- only what changed (DELTA)

/** Every item under `dir`: kind, mode, contents or target. */
function tree(dir) {
  const out = {};
  const walk = (rel) => {
    for (const n of fs.readdirSync(path.join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${n}` : n;
      const p = path.join(dir, r);
      const st = fs.lstatSync(p);
      out[r] = [st.mode.toString(8), st.isSymbolicLink() ? fs.readlinkSync(p)
        : st.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : ''].join(' ');
      if (st.isDirectory()) walk(r);
    }
  };
  walk('');
  return out;
}
const xattrs = (dir) => spawnSync('/usr/bin/xattr', ['-r', dir], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l && !/com\.apple\.provenance$/.test(l));

/** One app from `here`, the zip on `s` and `list`; `folder` is where it goes. */
function putTogether(s, list, here, folder, { mode = 'range', stop, version = '2.0.0' } = {}) {
  Object.assign(s, { mode, etag: '"one"', sent: 0, asks: [], n: 0 });
  fs.rmSync(folder, { recursive: true, force: true });
  const file = `${folder}.files.gz`;
  fs.writeFileSync(file, Buffer.isBuffer(list) ? list : zlib.gzipSync(JSON.stringify(list)));
  return new Promise((resolve, reject) => {
    execFile(path.join(unitOut, 'update-unit'), ['--app-delta', `${s.base}/p.zip`, s.base, file, version, here, folder,
      ...(stop === undefined ? [] : [String(stop)])], { encoding: 'utf8' },
    (err, so, se) => (err ? reject(new Error(se)) : resolve({ ...JSON.parse(so), log: se })));
  });
}

test('DELTA: the new app from the running one and the parts of the zip that changed; in doubt nothing is left of it',
  { skip: hasSwift ? false : 'needs swiftc (macOS)', timeout: 180000 }, async () => {
    assert.ok(unitOut && fs.existsSync(path.join(unitOut, 'update-unit')), 'the unit binary (first test)');
    const work = fs.mkdtempSync(path.join(unitOut, 'delta-'));
    const [old, neu] = ['old', 'new'].map((d) => path.join(work, d, 'Worship Rig.app'));
    const res = (app, r) => path.join(app, 'Contents/Resources', r);
    const put = (app, r, b, mode = 0o644) => {
      fs.mkdirSync(path.dirname(path.join(app, r)), { recursive: true });
      fs.writeFileSync(path.join(app, r), b);
      fs.chmodSync(path.join(app, r), mode);
    };
    for (let i = 0; i < 40; i += 1) {
      const b = crypto.randomBytes(150000);
      put(old, `Contents/Resources/app/${i % 4}/${i}.mp3`, b);
      put(neu, `Contents/Resources/app/${i % 4}/${i}.mp3`, i === 7 ? crypto.randomBytes(60000) : i === 31 ? crypto.randomBytes(300000) : b);
    }
    const text = (n) => Array.from({ length: 9000 }, (_, i) => `line ${i} of ${n}`).join('\n');
    put(old, 'Contents/MacOS/Worship Rig', text('old'), 0o755);
    put(neu, 'Contents/MacOS/Worship Rig', text('new'), 0o755);
    put(old, 'Contents/Info.plist', 'one');
    put(neu, 'Contents/Info.plist', 'two');
    put(neu, 'Contents/Resources/added/deep/new.txt', 'new');
    put(neu, 'Contents/Resources/empty.txt', '');
    put(old, 'Contents/Resources/gone.txt', 'not in the new one');
    fs.symlinkSync('../Info.plist', path.join(neu, 'Contents/Resources/link'));
    const zipFile = path.join(work, 'p.zip');
    const pack = () => {
      const z = spawnSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', neu, zipFile]); // as package-release.sh
      assert.equal(z.status, 0, String(z.stderr));
      return fs.readFileSync(zipFile);
    };
    const zip = pack();
    const list = appList(zip, 'p.zip', neu, '2.0.0');
    assert.deepEqual([list.files.length, list.links.length], [44, 1]);
    // what isn't the app in the zip is no list
    fs.writeFileSync(path.join(neu, 'Contents/Info.plist'), 'tow');
    assert.throws(() => appList(zip, 'p.zip', neu, '2.0.0'), /Info\.plist isn't the file on the disk/);
    fs.writeFileSync(path.join(neu, 'Contents/Info.plist'), 'two');
    fs.writeFileSync(path.join(neu, 'Contents/extra'), '');
    assert.throws(() => appList(zip, 'p.zip', neu, '2.0.0'), /extra isn't in the zip/);
    fs.rmSync(path.join(neu, 'Contents/extra'));

    // the running copy, as it is on a Mac: from a dmg, with other modes here and there, with something of the user's in it
    spawnSync('/usr/bin/xattr', ['-rw', 'com.apple.quarantine', '0081;0;Safari;', old]);
    spawnSync('/usr/bin/xattr', ['-w', 'com.apple.FinderInfo', 'x'.repeat(32), res(old, 'app/1/1.mp3')]);
    fs.chmodSync(res(old, 'app/2/2.mp3'), 0o600);
    fs.writeFileSync(res(old, 'mine.txt'), 'mine');
    const before = tree(old);
    const want = tree(path.dirname(neu));
    const folder = path.join(work, 'unzipped');
    const s = await zipServer(zip);
    const gz = zlib.gzipSync(JSON.stringify(list)).length;
    try {
      const good = async (o, most) => {
        const r = await putTogether(s, list, old, folder, o);
        assert.equal(r.end, 'made', `${JSON.stringify(o)}: ${r.end} ${r.log}`);
        assert.deepEqual(tree(folder), want, 'the published app, item by item');
        assert.deepEqual(xattrs(folder), [], 'nothing of the old copy sticks to it');
        assert.ok(s.sent < most, `${s.sent} bytes`);
        assert.equal(r.calls, 1);
        return r;
      };
      const r = await good({}, 500000);
      assert.ok(r.got === r.total && r.total === s.sent + gz, `${r.got} of ${r.total}: ${s.sent} and the list's ${gz}`);
      for (const mode of ['bare', 'busy', 'drops']) await good({ mode }, 500000);
      // a file of the running copy that somebody changed (the same size), took away, or put a link in the place of
      const three = [0, 5, 10].map((i) => res(old, `app/${i % 4}/${i}.mp3`));
      const was = three.map((p) => fs.readFileSync(p));
      fs.writeFileSync(three[0], Buffer.from(was[0].map((x) => x ^ 1)));
      fs.rmSync(three[1]);
      fs.rmSync(three[2]);
      fs.writeFileSync(path.join(work, 'elsewhere'), was[2]);
      fs.symlinkSync(path.join(work, 'elsewhere'), three[2]);
      await good({}, 1000000);
      assert.ok(s.sent > 800000, 'those three came');
      fs.rmSync(three[2]);
      three.forEach((p, i) => fs.writeFileSync(p, was[i]));
      assert.deepEqual(tree(old), before, 'the running copy is only read');

      const none = async (o, why, l = list) => {
        const x = await putTogether(s, l, old, folder, o);
        assert.match(x.end, why, JSON.stringify(o));
        assert.deepEqual([x.left, x.calls], [false, 1], `${x.end}: nothing is left`);
      };
      for (const [mode, why] of [['whole', /^whole: the server sends the whole file/], ['lies', /^whole: .*isn’t what the list says/],
        ['shifts', /^whole: another part/], ['changes', /^whole: the server sends/], ['mixes', /^whole: the file on the server changed/],
        ['dead', /^whole: /], ['gone', /^whole: HTTP 404/]]) {
        await none({ mode }, why);
      }
      // Cancel, at once and in the middle
      await none({ stop: 0 }, /^cancelled$/);
      await none({ mode: 'slow', stop: gz + 100000 }, /^cancelled$/);
      // a list that lies
      const lie = (f) => { const l = structuredClone(list); f(l); return l; };
      const plist = (l) => l.files.find((x) => x[0] === 'Contents/Info.plist');
      const same = (l) => l.files.find((x) => x[0].endsWith('/3.mp3'));
      await none({}, /^whole: .*isn’t what the list says/, lie((l) => { plist(l)[3] = 'ab'.repeat(32); }));
      await none({}, /^whole: .*isn’t what the list says/, lie((l) => { same(l)[3] = 'ab'.repeat(32); }));
      await none({}, /^whole: .*isn’t what the list says/, lie((l) => { plist(l)[2] = 4; }));
      await none({}, /^whole: .*isn’t what the list says/, lie((l) => { plist(l)[4] += 1; }));
      await none({}, /^refused$/, lie((l) => { plist(l)[0] = '../../escaped'; }));
      await none({}, /^refused$/, lie((l) => { l.links.push(['Contents/out', '../../..']); }));
      await none({ version: '2.0.1' }, /^refused$/);
      assert.equal(fs.existsSync(path.join(work, 'escaped')), false);
      // too little to gain: another app altogether
      const x = await putTogether(s, list, path.join(ROOT, 'app'), folder);
      assert.match(x.end, /^whole: \d+ of \d+ KB are new/);
      assert.equal(s.sent, 0, 'and nothing was fetched to find that out');
    } finally {
      s.close();
    }
  });

// By hand, with published zips: RIG_APP_ZIPS=<installed.zip>:<new.zip>:<new version> node --test test/unit/native-shell/update-install.test.mjs
test('DELTA: two real releases of Rig', { skip: !hasSwift || (process.env.RIG_APP_ZIPS ? false : 'RIG_APP_ZIPS'), timeout: 180000 }, async () => {
  const [a, b, version] = process.env.RIG_APP_ZIPS.split(':');
  const work = fs.mkdtempSync(path.join(unitOut, 'real-'));
  for (const [z, d] of [[a, 'old'], [b, 'new']]) assert.equal(spawnSync('/usr/bin/ditto', ['-x', '-k', z, path.join(work, d)]).status, 0);
  const zip = fs.readFileSync(b);
  const gz = zlib.gzipSync(JSON.stringify(appList(zip, path.basename(b), path.join(work, 'new/Worship Rig.app'), version)), { level: 9 });
  const s = await zipServer(zip);
  try {
    const folder = path.join(work, 'unzipped');
    const r = await putTogether(s, gz, path.join(work, 'old/Worship Rig.app'), folder, { version });
    assert.equal(r.end, 'made', r.log);
    assert.deepEqual(tree(folder), tree(path.join(work, 'new')), 'the published app, item by item');
    const c = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path.join(folder, 'Worship Rig.app')], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    console.log(`${version}: ${s.sent} bytes in ${s.asks.length} requests and a list of ${gz.length}, of ${zip.length}; ${r.ms} ms, cpu ${r.cpuMs} ms, `
      + `at most ${r.maxMB} MB`);
  } finally {
    s.close();
  }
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
