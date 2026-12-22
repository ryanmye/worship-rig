// Lane N9: the update check in the native Mac shell, the parts that run on Linux.
//   - what the port adds to 1.x's checker (1.x's own cases run against both in test/unit/shell/update-check.test.mjs):
//     the line rule (2.x is never offered 1.x, nor 1.x 2.x) and the release list (pickRelease)
//   - the page members (app/js/native-shell/70-update.js) over a fake rigShell: updateInfo / updateFetch /
//     updateSaveCache / updateOpen, argument checks, the iPad (none), errors that stay quiet
//   - the self-test's updateProbe (RigSelfTest.swift raw string) on the same fake shell, with its fake feed
//   - the Swift twins, read as text: the methods, the fixed URL, N10's asset names, the self-test isolation
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT, loadShell, plain } from './fake-shell.mjs';

const require = createRequire(import.meta.url);
const electron = require('../../../update-check.js');
const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared');
const swift = (f) => fs.readFileSync(path.join(SWIFT, f), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));
const withGlobals = (win) => Object.assign(win, { URL, setTimeout, clearTimeout });
const U = loadShell({ pre: withGlobals }).win.__rigShell.updateCore;

const R = `https://github.com/${U.REPO}/releases`;
/** One release as the API lists it, with N10's asset names (as RigSelfTest.feedRelease writes them). */
const rel = (tag, o = {}) => ({
  tag_name: tag, draft: false, prerelease: false, html_url: `${R}/tag/${tag}`,
  assets: ['Worship-Rig-arm64.dmg', 'Worship-Rig-arm64.zip'].map((name) => ({ name,
    browser_download_url: `${R}/download/${tag}/${name}` })),
  ...o,
});
/** The self-test's feed for a bundle of major `m` (RigSelfTestRunner.writeUpdateFeed). */
const selftestFeed = (m) => [rel(`v${m + 1}.0.0`), rel(`v${m}.1000.0`, { prerelease: true }), rel(`v${m}.999.0`),
  rel(`v${Math.max(m - 1, 0)}.999.0`)];

test('INTEL (D93): an Intel Mac is offered the newest release that has Intel files; an arm64 one as before', () => {
  const asset = (t, n) => ({ name: n, browser_download_url: `${R}/download/${t}/${n}` });
  const mk = (t, ...archs) => ({ tag_name: t, draft: false, prerelease: false, html_url: `${R}/tag/${t}`,
    assets: archs.map((a) => asset(t, `Worship-Rig-${a}.dmg`)) });
  const list = [mk('v2.7.0', 'arm64'), mk('v2.6.1', 'arm64', 'x64'), mk('v2.6.0', 'arm64', 'x64')];
  const at = (arch) => U.pickRelease(list, { currentVersion: '2.6.0', arch });
  assert.equal(at('arm64').latest, '2.7.0');
  assert.equal(at('x64').latest, '2.6.1');
  assert.equal(at('x64').downloadUrl, `${R}/download/v2.6.1/Worship-Rig-x64.dmg`);
  assert.deepEqual(plain(U.pickRelease([mk('v2.7.0', 'arm64')], { currentVersion: '2.6.0', arch: 'x64' })),
    { error: 'no-release' }, 'none yet: up to date');
});

test('sameLine: the same major only; an unreadable version has no line', () => {
  assert.equal(U.sameLine('v2.0.1', '2.0.0'), true);
  assert.equal(U.sameLine('v2.9.0-beta.1', '2.0.0'), true);
  assert.equal(U.sameLine('v1.9.9', '2.0.0'), false);
  assert.equal(U.sameLine('v3.0.0', '2.0.0'), false);
  assert.equal(U.sameLine('v2.0.0', '1.1.1'), false, 'vice versa');
  assert.equal(U.sameLine('v2.0.0', '?'), false);
  assert.equal(U.sameLine('latest', '2.0.0'), false);
});

test('parseRelease: a release of another major is no release of ours (both directions)', () => {
  assert.equal(U.parseRelease(rel('v1.1.2'), { currentVersion: '2.0.0', arch: 'arm64' }), null);
  assert.equal(U.parseRelease(rel('v2.0.0'), { currentVersion: '1.1.1', arch: 'arm64' }), null);
  assert.deepEqual(plain(U.parseRelease(rel('v2.0.1'), { currentVersion: '2.0.0', arch: 'arm64' })), {
    latest: '2.0.1', update: true, pageUrl: `${R}/tag/v2.0.1`,
    downloadUrl: `${R}/download/v2.0.1/Worship-Rig-arm64.dmg`, asset: 'Worship-Rig-arm64.dmg' });
  // 1.x's module (unchanged, the shipped 1.1.x behaviour) does offer a 2.x release: U9 item 3 / N9 report
  assert.equal(electron.parseRelease(rel('v2.0.0'), { currentVersion: '1.1.1', arch: 'arm64' }).update, true);
});

test('pickRelease: the newest published release of the line from a list; none of the line = no-release', () => {
  const o = { currentVersion: '2.0.0', arch: 'arm64' };
  // D44: a 1.1.2 published after 2.0.x is first in the API's list (and would be /releases/latest)
  const list = [rel('v1.1.2'), rel('v2.0.3', { draft: true }), rel('v2.1.0-rc.1', { prerelease: true }), rel('v2.0.2'),
    rel('v3.0.0'), { tag_name: 'nightly' }, 'junk', rel('v2.0.1'), rel('v1.9.0')];
  assert.equal(U.pickRelease(list, o).latest, '2.0.2');
  assert.equal(U.pickRelease(list, { ...o, currentVersion: '1.1.1' }).latest, '1.9.0', '1.x picks its own line');
  assert.equal(U.pickRelease(list, { ...o, currentVersion: '3.0.0' }).update, false);
  assert.deepEqual(plain(U.pickRelease([rel('v1.1.2'), rel('v1.1.1')], o)), { error: 'no-release' });
  assert.deepEqual(plain(U.pickRelease([], o)), { error: 'no-release' });
  assert.deepEqual(plain(U.pickRelease(['junk', { tag_name: 'x' }], o)), { error: 'bad-response' });
  // a semver pre-release tag that GitHub lists as a full release counts (1.x's compareVersions orders it)
  assert.equal(U.pickRelease([rel('v2.1.0-beta.1')], o).latest, '2.1.0-beta.1');
  // one object (/releases/latest, a test feed): another line is no-release, not bad-response
  assert.deepEqual(plain(U.pickRelease(rel('v1.1.2'), o)), { error: 'no-release' });
  assert.deepEqual(plain(U.pickRelease(rel('v2.0.0', { draft: true }), o)), { error: 'bad-response' });
  assert.equal(U.pickRelease(rel('v2.0.5'), o).latest, '2.0.5');
  // the self-test's feed: only <major>.999.0 may count
  assert.equal(U.pickRelease(selftestFeed(2), o).latest, '2.999.0');
  assert.equal(U.pickRelease(selftestFeed(2), o).downloadUrl, `${R}/download/v2.999.0/Worship-Rig-arm64.dmg`);
});

test('checker: a 2.x app with only 1.x releases has the latest; a cached other-line version is not known', async () => {
  const res = (body) => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => body });
  const mk = (o) => U.createUpdateChecker({ supported: true, currentVersion: '2.0.0', arch: 'arm64',
    fetch: async () => res([rel('v1.1.2'), rel('v1.1.1')]), now: () => 1e12, readCache: () => null,
    writeCache: () => {}, setTimeout: () => null, clearTimeout: () => {}, ...o });
  const s = await mk().checkNow();
  assert.equal(s.state, 'latest');
  assert.equal(s.latest, '2.0.0');
  assert.equal(s.downloadUrl, null);
  const cached = mk({ readCache: () => ({ attemptAt: 1e12, checkedAt: 1e12, latest: '1.9.9', pageUrl: `${R}/tag/v1.9.9`,
    downloadUrl: `${R}/download/v1.9.9/Worship-Rig-arm64.dmg` }) });
  assert.equal(cached.status().state, 'idle');
  assert.equal(cached.status().latest, null);
  assert.equal(cached.urlFor('download'), U.RELEASES_PAGE);
});

/** The shell's RigUpdate as a fake: answers like RigUpdate.handle; `feed` is the JSON the fetch returns. */
function rigUpdate(o = {}) {
  const st = { fetches: 0, enabled: false, refusedOff: 0, saved: [], opened: [], installCalls: [], step: 0, info: { current: '2.0.0',
    arch: 'arm64', supported: true, feed: true, launchDelayMs: 0, ...o.info }, feed: o.feed ?? selftestFeed(2) };
  if (o.cache !== undefined) st.info.cache = o.cache;
  const handlers = {
    updateInfo: () => (o.infoError ? { error: o.infoError } : st.info),
    updateSetEnabled: (b) => {
      st.enabled = b.on === true;
      return { ok: true, enabled: st.enabled };
    },
    updateFetch: () => {
      if (!st.enabled) { // RigUpdate.fetch: Swift's own copy of the switch (n9-skeptic N3)
        st.refusedOff += 1;
        return { error: 'off' };
      }
      st.fetches += 1;
      if (o.fetch) return o.fetch();
      return { status: 200, body: JSON.stringify(st.feed) };
    },
    updateSaveCache: (b) => {
      st.saved.push(b.cache);
      return { ok: true };
    },
    // AUTOUPDATE (2.0.2): `o.install` is the list of states updateInstallStatus walks through (the last one stays)
    updateInstall: (b) => {
      st.installCalls.push(b);
      st.step = 0;
      return o.installStart || (o.install ? o.install[0] : { state: 'checking' });
    },
    updateInstallStatus: () => {
      const list = o.install || [{ state: 'failed', error: 'offline' }];
      st.step = Math.min(st.step + 1, list.length - 1);
      return list[st.step];
    },
    updateOpen: (b) => {
      const safe = electron.safeOpenUrl(b.url) === b.url; // RigUpdate.safeOpenUrl's verdict on an href
      if (!safe) return { error: 'refused' };
      st.opened.push(b.url);
      return { ok: true, url: b.url, opened: false };
    },
  };
  const shell = loadShell({ handlers, pre: withGlobals, config: { platform: o.platform || 'macos' } });
  return { ...shell, st, rig: shell.win.rig };
}
const until = async (cond, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('members: setUpdateCheck → updateInfo once, the launch check through updateFetch, the cache saved', async () => {
  const k = rigUpdate();
  const seen = [];
  const off = k.rig.onUpdateStatus((s) => seen.push(s.state));
  assert.deepEqual(plain(await k.rig.setUpdateCheck('on')), { error: 'expected a boolean' });
  assert.equal(k.handler.calls.length, 0, 'refused before any message to Swift');
  const s0 = await k.rig.setUpdateCheck(true);
  assert.equal(s0.enabled, true);
  assert.equal(s0.supported, true);
  assert.equal(s0.current, '2.0.0');
  await until(() => seen.includes('update'));
  assert.deepEqual(seen, ['idle', 'checking', 'update']);
  const s = plain(await k.rig.getUpdateStatus());
  assert.equal(s.latest, '2.999.0');
  assert.equal(s.downloadUrl, `${R}/download/v2.999.0/Worship-Rig-arm64.dmg`);
  assert.equal(s.asset, 'Worship-Rig-arm64.dmg');
  assert.equal(k.st.fetches, 1);
  assert.equal(k.st.saved.length, 1);
  assert.equal(JSON.parse(k.st.saved[0]).latest, '2.999.0', 'updateSaveCache gets JSON text');
  assert.equal(k.handler.calls.filter((c) => c.m === 'updateInfo').length, 1, 'one checker per document');
  assert.deepEqual(k.handler.calls.find((c) => c.m === 'updateFetch'), { m: 'updateFetch' }, 'the page names no URL');
  // Check now ignores the once-a-day rule; turning off and on again within the day fetches nothing
  await k.rig.checkForUpdate();
  assert.equal(k.st.fetches, 2);
  await k.rig.setUpdateCheck(false);
  await k.rig.setUpdateCheck(true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(k.st.fetches, 2, 'at most one automatic check a day');
  off();
  // open: the download, then the release page; both through updateOpen with this repo's URL
  assert.deepEqual(plain(await k.rig.openUpdate('download')),
    { ok: true, url: `${R}/download/v2.999.0/Worship-Rig-arm64.dmg` });
  assert.deepEqual(plain(await k.rig.openUpdate('anything')), { ok: true, url: `${R}/tag/v2.999.0` });
  assert.deepEqual(k.st.opened, [`${R}/download/v2.999.0/Worship-Rig-arm64.dmg`, `${R}/tag/v2.999.0`]);
  await k.rig.setUpdateCheck(false);
  assert.equal(k.warns.length, 0, plain(k.warns));
});

test('members: the cache from updateInfo shows the notice before any request; a relaunch in the day asks nothing',
  async () => {
    const cache = JSON.stringify({ attemptAt: Date.now() - 3600e3, checkedAt: Date.now() - 3600e3, error: null,
      latest: '2.1.0', pageUrl: `${R}/tag/v2.1.0`, downloadUrl: `${R}/download/v2.1.0/Worship-Rig-arm64.dmg`,
      asset: 'Worship-Rig-arm64.dmg' });
    const k = rigUpdate({ cache });
    const s = await k.rig.getUpdateStatus();
    assert.equal(s.state, 'update');
    assert.equal(s.latest, '2.1.0');
    await k.rig.setUpdateCheck(true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(k.st.fetches, 0);
    await k.rig.setUpdateCheck(false);
    // a cache that isn't JSON is no cache (one check more)
    const bad = rigUpdate({ cache: '{nope' });
    assert.equal((await bad.rig.getUpdateStatus()).state, 'idle');
  });

test('members: unsupported (Debug build, self-test without a feed) never fetches; Swift errors stay quiet',
  async () => {
    const u = rigUpdate({ info: { supported: false } });
    await u.rig.setUpdateCheck(true);
    const s = await u.rig.checkForUpdate();
    assert.equal(s.state, 'unsupported');
    assert.equal(u.st.fetches, 0);
    // updateInfo failing (an older shell): unsupported, one warn, never a fetch
    const e = rigUpdate({ infoError: 'unknown method updateInfo' });
    assert.equal((await e.rig.checkForUpdate()).state, 'unsupported');
    assert.equal(e.st.fetches, 0);
    assert.equal(e.warns.length, 1);
    // the shell's request failing → Check now says offline; GitHub's rate limit → rate-limited
    const on = async (o) => {
      const k = rigUpdate({ info: { launchDelayMs: 600000 }, ...o });
      await k.rig.setUpdateCheck(true);
      return k;
    };
    const off = await on({ fetch: () => ({ error: 'offline' }) });
    assert.equal((await off.rig.checkForUpdate()).error, 'offline');
    const rl = await on({ fetch: () => ({ status: 403, body: '{}', rateRemaining: '0' }) });
    assert.equal((await rl.rig.checkForUpdate()).error, 'rate-limited');
    const nf = await on({ fetch: () => ({ status: 404, body: '' }) });
    const nfs = await nf.rig.checkForUpdate();
    assert.equal(nfs.state, 'latest', 'no release (or no feed file) counts as up to date');
    assert.equal(nfs.error, null);
    const junk = await on({ fetch: () => ({ status: 200, body: '<html>' }) });
    assert.equal((await junk.rig.checkForUpdate()).error, 'bad-response');
    for (const k of [off, rl, nf, junk]) await k.rig.setUpdateCheck(false);
  });

test('members: a forged cache opens only the releases page; Swift refusing a URL is an error', async () => {
  const forged = rigUpdate({ cache: JSON.stringify({ attemptAt: 1, checkedAt: 1, latest: '2.9.0',
    downloadUrl: 'https://evil.example/x.dmg', pageUrl: `${R}/../../evil` }) });
  assert.deepEqual(plain(await forged.rig.openUpdate('download')), { ok: true, url: U.RELEASES_PAGE });
  const other = rigUpdate({ cache: JSON.stringify({ attemptAt: 1, checkedAt: 1, latest: '9.0.0',
    downloadUrl: `${R}/download/v9.0.0/Worship-Rig-arm64.dmg` }) });
  assert.equal((await other.rig.getUpdateStatus()).state, 'idle', 'a cached 9.x is another line');
  assert.deepEqual(plain(await other.rig.openUpdate('download')), { ok: true, url: U.RELEASES_PAGE });
  const k = rigUpdate();
  k.win.webkit.messageHandlers.rigShell.postMessage = ((post) => (b) => (b.m === 'updateOpen'
    ? Promise.resolve({ error: 'refused: only this app’s GitHub release pages and downloads are opened' })
    : post(b)))(k.win.webkit.messageHandlers.rigShell.postMessage.bind(k.handler));
  await k.rig.setUpdateCheck(true);
  await until(() => k.st.fetches === 1); // the launch check (delay 0)
  assert.match((await k.rig.openUpdate('download')).error, /^refused/);
  await k.rig.setUpdateCheck(false);
});

test('the off switch (settings.updateCheck false): zero requests with the fake feed, Check now included', async () => {
  // shell-mirror's first mirror at boot is setUpdateCheck(false); the launch delay is 0, so a check would be at once
  const k = rigUpdate({ info: { launchDelayMs: 0 } });
  const s0 = await k.rig.setUpdateCheck(false);
  assert.equal(s0.enabled, false);
  await new Promise((r) => setTimeout(r, 50));
  const s = await k.rig.checkForUpdate();
  assert.equal(s.enabled, false);
  assert.equal(s.state, 'idle');
  await k.rig.getUpdateStatus();
  await k.rig.openUpdate('page'); // the releases page in the browser, asked for by a click: not the app's request
  assert.equal(k.st.fetches, 0, 'no updateFetch while off');
  assert.equal(k.st.refusedOff, 0, 'the page did not even ask');
  assert.deepEqual(k.handler.calls.map((c) => c.m).filter((m) => m !== 'updateOpen'),
    ['updateInfo', 'updateSetEnabled']);
  assert.deepEqual(k.handler.calls.find((c) => c.m === 'updateSetEnabled'), { m: 'updateSetEnabled', on: false });
  // on → the launch check; off again mid-day → the hourly tick and Check now stay quiet
  await k.rig.setUpdateCheck(true);
  await until(() => k.st.fetches === 1);
  await k.rig.setUpdateCheck(false);
  await k.rig.checkForUpdate();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(k.st.fetches, 1);
  // 1.x's own Check now (Electron main) ignored the switch; Settings now hides the button while it is off, for both
  const mac = fs.readFileSync(path.join(ROOT, 'app/js/views/settings-mac.js'), 'utf8');
  assert.match(mac, /check\.hidden = s\.state === 'unsupported' \|\| !status \|\| !on \|\| working;/);
});

test('the iPad gets no update members; the script installs once per document', () => {
  const ipad = rigUpdate({ platform: 'ipados' });
  for (const m of ['setUpdateCheck', 'checkForUpdate', 'getUpdateStatus', 'onUpdateStatus', 'openUpdate',
    'installUpdate']) {
    assert.equal(typeof ipad.rig[m], 'undefined', m);
  }
  assert.equal(ipad.win.__rigShell.updateCore, undefined);
  const mac = rigUpdate();
  const first = mac.rig.setUpdateCheck;
  mac.run();
  assert.equal(mac.rig.setUpdateCheck, first);
});

// ---- AUTOUPDATE (2.0.2): rig.installUpdate over the fake shell

test('installUpdate: install place from updateInfo, Swift gets no arguments, progress polled until done', async () => {
  const k = rigUpdate({ info: { launchDelayMs: 600000, install: { ok: true, reason: 'ok' } },
    install: [{ state: 'checking' }, { state: 'downloading', version: '2.999.0', progress: 0.25, received: 25,
      total: 100 }, { state: 'downloading', version: '2.999.0', progress: 1, received: 100, total: 100 },
    { state: 'verifying', version: '2.999.0' }, { state: 'failed', error: 'checksum', detail: 'mismatch' }] });
  const s0 = plain(await k.rig.getUpdateStatus());
  assert.deepEqual(s0.install, { can: true, reason: 'ok', last: null, state: 'idle' });
  const states = [];
  const progress = [];
  k.rig.onUpdateStatus((s) => {
    if (states[states.length - 1] !== s.install.state) states.push(s.install.state);
    if (s.install.progress !== undefined) progress.push(s.install.progress);
  });
  const s1 = await k.rig.installUpdate();
  assert.equal(s1.install.state, 'checking');
  assert.deepEqual(plain(k.st.installCalls), [{ m: 'updateInstall' }], 'the page names no URL or version');
  await until(() => states.includes('failed'), 4000);
  assert.deepEqual(states, ['checking', 'downloading', 'verifying', 'failed']);
  assert.deepEqual(progress, [0.25, 1]);
  const s2 = plain(await k.rig.getUpdateStatus());
  assert.equal(s2.install.error, 'checksum');
  assert.equal(s2.install.detail, 'mismatch');
  const polls = k.handler.calls.filter((c) => c.m === 'updateInstallStatus').length;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(k.handler.calls.filter((c) => c.m === 'updateInstallStatus').length, polls, 'polling stopped');
  assert.equal(k.st.fetches, 0, 'installing is not a check');
});

test('installUpdate: a second click while working sends nothing; place and last result come from updateInfo',
  async () => {
    const k = rigUpdate({ info: { launchDelayMs: 600000, install: { ok: false, reason: 'read-only' },
      lastInstall: { result: 'rolled-back', detail: 'could not move the new app into place' } },
    install: [{ state: 'downloading', progress: 0 }, { state: 'downloading', progress: 0.5 },
      { state: 'failed', error: 'download' }] });
    const s = plain(await k.rig.getUpdateStatus());
    assert.deepEqual(s.install, { can: false, reason: 'read-only', state: 'idle',
      last: { result: 'rolled-back', detail: 'could not move the new app into place' } });
    let last = null;
    k.rig.onUpdateStatus((x) => { last = x.install.state; });
    await k.rig.installUpdate();
    await k.rig.installUpdate();
    assert.equal(k.st.installCalls.length, 1);
    await until(() => last === 'failed', 4000);
    // a shell without the method (an older Swift) is a plain failure, never a throw
    const old = rigUpdate({ info: { launchDelayMs: 600000 } });
    delete old.handlers;
    old.win.webkit.messageHandlers.rigShell.postMessage = ((post) => (b) => (b.m === 'updateInstall'
      ? Promise.resolve({ error: 'unknown method updateInstall' }) : post(b)))(
      old.win.webkit.messageHandlers.rigShell.postMessage.bind(old.handler));
    const f = await old.rig.installUpdate();
    assert.equal(f.install.state, 'failed');
    assert.equal(f.install.can, false, 'no install place from an old updateInfo');
  });

// ---- the self-test's probe (RigSelfTest.swift `updateProbe`) and the Swift twins, read as text

const selftestSwift = swift('RigSelfTest.swift');
const AsyncFunction = (async () => {}).constructor;
/** The body of `static let <name> = #"""…"""#`, dedented by its closing delimiter (selftest-scripts.test.mjs). */
function rawString(name) {
  const m = new RegExp(`static let ${name} = #"""\\n([\\s\\S]*?)\\n( *)"""#`).exec(selftestSwift);
  assert.ok(m, `${name} not found as a raw string`);
  return m[1].split('\n').map((l) => l.slice(m[2].length)).join('\n');
}

test('updateProbe: Check now against the self-test feed, both opens, two refusals, the URL vectors', async () => {
  const body = rawString('updateProbe');
  assert.ok(!body.includes('"""') && !/\\#\(/.test(body), 'no Swift interpolation in the JS');
  const k = rigUpdate({ info: { launchDelayMs: 600000 } }); // RigHost's self-test delay
  await k.rig.setUpdateCheck(true); // shell-mirror at boot
  const out = JSON.parse(await new AsyncFunction('window', body)(k.win));
  assert.equal(out.probeError, undefined, out.probeError);
  assert.equal(out.status.state, 'update');
  assert.equal(out.status.latest, '2.999.0');
  assert.equal(out.status.downloadUrl, `${R}/download/v2.999.0/Worship-Rig-arm64.dmg`);
  assert.deepEqual(out.states, ['checking', 'update']);
  assert.deepEqual(out.download, { ok: true, url: `${R}/download/v2.999.0/Worship-Rig-arm64.dmg` });
  assert.deepEqual(out.page, { ok: true, url: `${R}/tag/v2.999.0` });
  assert.ok(out.evil.error && out.otherPath.error);
  assert.deepEqual(k.st.opened, [out.download.url, out.page.url], 'download first (stepUpdate: opened.first)');
  // the vectors: the counts stepUpdate requires, and every verdict is 1.x's (both modules agree)
  assert.ok(out.urls.length >= 40, out.urls.length);
  const accepted = out.urls.filter((v) => v.js !== null);
  assert.ok(accepted.length >= 7, accepted.length);
  for (const v of out.urls) assert.equal(v.js, electron.safeOpenUrl(v.u), v.u);
  // the cases where the page's href differs from the raw input (Swift only ever sees the href)
  assert.ok(accepted.some((v) => v.js !== v.u && /caf%C3%A9$/.test(v.js)), 'non-ASCII: href is percent-encoded');
  assert.equal(k.warns.length, 0);
  // the probe never runs a page without the members
  const none = JSON.parse(await new AsyncFunction('window', body)({}));
  assert.equal(none.error, 'no update members');
  // the off switch inside the probe (no store here: straight through rig): Check now sent nothing
  assert.equal(out.offVia, 'rig');
  assert.equal(out.off.enabled, false);
  assert.equal(out.onAgain, true);
  assert.equal(k.st.fetches, 1, 'one request in the probe: Check now while on (stepUpdate: update-off)');
  assert.deepEqual(out.offDirect, { error: 'off' }, 'updateFetch past the page while off: Swift refuses');
  assert.equal(k.st.enabled, true, 'switched on again');
  // n9-skeptic N4: the page accepts each stricter case (Swift must refuse it: stepUpdate)
  assert.equal(out.stricter.length, 5);
  for (const v of out.stricter) {
    assert.equal(v.js, electron.safeOpenUrl(v.u), v.u);
    assert.notEqual(v.js, null, `${v.u}: the page accepts it`);
    // updurl-skeptic K-4: a URL parser on whatwg/url's current path set (Safari 26) encodes ^ as %5E
    assert.ok(/[?#|^[\]]|%5E/i.test(v.js), `${v.js}: outside RFC 3986's path set or an empty query / fragment`);
  }
  await k.rig.setUpdateCheck(false); // the 10-minute launch timer
});

test('Swift: RigUpdate answers its five methods, fetches the page’s fixed URL, opens only via safeOpenUrl', () => {
  const s = swift('RigUpdate.swift');
  assert.match(s, new RegExp('let methods: \\[String\\] = \\["updateInfo", "updateSetEnabled", "updateFetch", '
    + '"updateSaveCache", "updateOpen",\\s+"updateInstall", "updateInstallStatus"\\]'));
  assert.ok(s.includes(`static let releasesAPI = "${U.LATEST_API}"`), 'the same fixed URL as 70-update.js');
  assert.ok(s.includes(`static let releasesPage = "${U.RELEASES_PAGE}"`));
  assert.ok(s.includes(`static let repo = "${U.REPO}"`));
  assert.ok(s.includes(`static let releasesPath = "/${U.REPO}/releases"`));
  assert.match(s, /static let timeout: TimeInterval = 15\b/, 'update-check.js FETCH_TIMEOUT_MS');
  assert.match(s, /static let arch: String = RigUpdateArch\.current\.rawValue/);
  assert.match(s, /URLSessionConfiguration\.ephemeral/);
  assert.match(s, /RIG_UPDATE_FEED/);
  assert.match(s, /guard feed\.isFileURL/, 'a feed is a file');
  // n9-skeptic fixes, read as text (Swift runs only on CI mac-check)
  assert.match(s, /guard enabled else \{ return reply\(\["error": "off"\], nil\) \}/, 'N3: Swift holds the switch');
  assert.match(s, /private\(set\) var enabled = false/, 'N3: off until the page says on');
  assert.match(s, /static let minInterval: TimeInterval = 60\n {4}static let maxPerHour = 10/, 'N3: the floor');
  assert.match(s, /URLSession\(configuration: conf, delegate: self\.redirects, delegateQueue: nil\)/, 'N1');
  assert.match(s, /willPerformHTTPRedirection/);
  assert.match(s, /comps\.host\?\.lowercased\(\) == RigUpdate\.apiHost/);
  assert.match(s, /static let apiHost = "api\.github\.com"/);
  assert.ok(s.indexOf('attributesOfItem') < s.indexOf('Data(contentsOf: feed)'), 'N5: stat before read');
  assert.match(s, /static let maxFeed = 1024 \* 1024/);
  assert.match(s, /type == FileAttributeType\.typeRegular/);
  assert.match(s, /if RigSelfTest\.requested \{ return true \}\n {8}return UserDefaults\.standard\.bool\(/,
    'N5: a Release build reads the feed only in the self-test or with the default');
  assert.match(s, /static let firstLaunchDelayMs = 5 \* 60 \* 1000/, 'N8');
  assert.match(s, /"Accept-Language"/, 'N9');
  assert.ok(!/removingPercentEncoding|URLComponents\(string:/.test(s.slice(s.indexOf('static func safeOpenUrl'),
    s.indexOf('final class RigUpdateRedirects'))), 'runtime risk 4: safeOpenUrl leans on no Foundation parser');
  // the request URL is never taken from the page's message
  const fetchFn = s.slice(s.indexOf('private func fetch('), s.indexOf('private func readFeed('));
  assert.ok(!/body\[/.test(fetchFn), 'fetch reads nothing from the message body');
  assert.match(fetchFn, /URL\(string: Self\.releasesAPI\)/);
  // opening: only after safeOpenUrl, and never with opensBrowser false
  const openFn = s.slice(s.indexOf('func openURL(_ raw: Any?)'), s.indexOf('static func safeOpenUrl'));
  assert.match(openFn, /guard let s = raw as\? String, let safe = Self\.safeOpenUrl\(s\)/);
  assert.ok(openFn.indexOf('if !opensBrowser') < openFn.indexOf('NSWorkspace.shared.open'));
  assert.equal((s.match(/NSWorkspace\.shared\.open/g) || []).length, 1, 'one way to open a URL');
  // RigHost: registered on the Mac only; the self-test never persists, never opens a browser, no launch check
  const host = swift('RigHost.swift');
  const reg = host.slice(host.indexOf('let updateHandler = RigUpdate()'), host.indexOf('update = updateHandler'));
  assert.ok(reg.length > 0, 'RigHost makes a RigUpdate');
  assert.match(host, /#if os\(macOS\)\n {8}let updateHandler = RigUpdate\(\)/);
  for (const line of ['updateHandler.persist = false', 'updateHandler.opensBrowser = false',
    'updateHandler.launchDelayMs = 600_000']) assert.ok(reg.includes(line), line);
  assert.match(reg, /if selfTest != nil \{/);
  assert.match(host, /router\.register\(updateHandler\)\n {8}update = updateHandler\n {8}#endif/);
  assert.match(s, /^#if os\(macOS\)$/m, 'the whole file is Mac only');
  // the self-test wires the feed and its step
  assert.match(selftestSwift, /host\.update\.feedURL = writeUpdateFeed\(tmp\)/);
  assert.match(selftestSwift, /stepUpdate\(\)\n {4}\}/, 'remote-v2 hands on to the update step');
  assert.match(selftestSwift, /report\.check\("update", ok/);
  assert.match(selftestSwift, /report\.check\("update-urls"/);
  assert.match(selftestSwift, /let offOK: Bool = fetches == 1 && offDisabled && swiftOff && onAgain/);
  assert.match(selftestSwift, /report\.check\("update-off", offOK, offDetail\)/);
  assert.match(selftestSwift, /report\.check\("update-url-parse", parseFails\.isEmpty, required: false/);
  assert.match(s, /fetching = true\n {8}fetchCount \+= 1/, 'counted after the guards: only requests that go out');
});

test('N10: the asset names the port offers are the ones package-release.sh and release-native.yml publish', () => {
  const pkg = fs.readFileSync(path.join(ROOT, 'native/apple/scripts/package-release.sh'), 'utf8');
  assert.match(pkg, /^ {2}arm64\) NAME="Worship-Rig-arm64";/m);
  assert.match(pkg, /^ {2}x64\) NAME="Worship-Rig-x64";/m);
  assert.equal(U.buildArch('x64'), 'x64');
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/release-native.yml'), 'utf8');
  assert.match(yml, /files=\(assets\/Worship-Rig-arm64\.dmg assets\/Worship-Rig-arm64\.zip/);
  assert.match(yml, /tags: \['v2\.\*'\]/, '2.x tags are v2.*: the line rule');
  const names = ['Worship-Rig-arm64.dmg', 'Worship-Rig-arm64.zip'];
  const a = (n) => ({ name: n, browser_download_url: `${R}/download/v2.0.1/${n}` });
  assert.equal(U.pickAsset(names.map(a), U.buildArch('arm64')).name, 'Worship-Rig-arm64.dmg');
  assert.equal(U.pickAsset([a(names[1])], 'arm64').name, 'Worship-Rig-arm64.zip');
  // RigUpdate.arch is what updateInfo sends; the page turns it into the asset's arch
  assert.equal(U.buildArch('arm64'), 'arm64');
});
