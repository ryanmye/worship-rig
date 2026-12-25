// E4: the JavaScript of the Mac app's --self-test (native/apple/Sources/Shared/RigSelfTest.swift), lifted out of the
// Swift raw strings and run under node, plus the migration fixture (native/apple/selftest/electron-backups) through
// the real store. The Swift around them is only built on the macOS CI runner; this is the part that runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createStore, memoryStorage, SCHEMA } from '../../../app/js/store.js';
import { loadShell, loadMini, plain } from '../native-shell/fake-shell.mjs';
import { createRelay } from '../../../app/js/shared/bus-relay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const swiftFile = path.join(root, 'native/apple/Sources/Shared/RigSelfTest.swift');
const swift = fs.readFileSync(swiftFile, 'utf8');
const fixtureDir = path.join(root, 'native/apple/selftest/electron-backups');
const AsyncFunction = (async () => {}).constructor;

/**
 * The body of `static let <name> = #"""…"""#`, dedented by the closing delimiter's indentation (Swift's rule).
 * @param {string} name @returns {string}
 */
function rawString(name) {
  const m = new RegExp(`static let ${name} = #"""\\n([\\s\\S]*?)\\n( *)"""#`).exec(swift);
  assert.ok(m, `${name} not found as a #"""…"""# raw string in RigSelfTest.swift`);
  const indent = m[2].length;
  return m[1].split('\n').map((l) => {
    const ok = l.trim() === '' || l.startsWith(' '.repeat(indent));
    assert.ok(ok, `${name}: a line is indented less than its closing """#`);
    return l.slice(indent);
  }).join('\n');
}

function swiftConst(name) {
  const m = new RegExp(`static let ${name} = "([^"]*)"`).exec(swift);
  assert.ok(m, `${name} not found`);
  return m[1];
}

/**
 * The fixture file RigBackups.latestAnywhere serves: the newest (mtime, then name: `newerFirst`; a git export gives
 * both the same mtime) that parses as a library. Mirrors `RigBackups.isLibrary` (review E5 open item 3).
 * @returns {string} file name
 */
function servedFixture() {
  const names = fs.readdirSync(fixtureDir).filter((f) => /^rig-\d{8}-\d{6}(-\d+)?\.json$/.test(f)).sort().reverse();
  for (const n of names) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(fixtureDir, n), 'utf8'));
    } catch {
      continue;
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.kind === 'song') continue;
    const songs = doc.songs && typeof doc.songs === 'object';
    if (!songs && doc.kind !== 'library') continue;
    if ('schema' in doc && !(typeof doc.schema === 'number' && doc.schema <= SCHEMA)) continue;
    return n;
  }
  return null;
}

function makeStore() {
  return createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
}

/** A window for the page hook: listeners, a console, optionally the rigSelfTest handler. */
function fakeWindow({ handler = true } = {}) {
  const posted = [];
  const listeners = {};
  const logged = [];
  const win = {
    console: { error: (...a) => logged.push(a), warn: () => {} },
    addEventListener: (type, fn, capture) => (listeners[type] ||= []).push({ fn, capture: !!capture }),
    webkit: handler ? { messageHandlers: { rigSelfTest: { postMessage: (m) => posted.push(m) } } } : undefined,
  };
  const fire = (type, ev) => (listeners[type] || []).forEach((l) => l.fn(ev));
  return { win, posted, listeners, logged, fire };
}

test('the Swift file has no interpolation or escapes inside the JS (raw strings only)', () => {
  for (const name of ['pageHook', 'bootProbe', 'importProbe', 'packsProbe', 'shellProbe', 'filesProbe', 'setlistProbe',
    'samplesProbe', 'appProbe', 'menubarProbe', 'miniProbe', 'remoteV2Probe', 'hotkeysProbe',
    'samplesDeleteProbe']) {
    const body = rawString(name);
    assert.ok(!body.includes('"""'), name);
    const phased = ['packsProbe', 'samplesProbe', 'appProbe', 'menubarProbe', 'miniProbe', 'remoteV2Probe',
      'hotkeysProbe'].includes(name);
    const extra = name === 'menubarProbe' ? ['since'] : name === 'miniProbe' ? ['id']
      : name === 'remoteV2Probe' ? ['device', 'check', 'want']
        : name === 'hotkeysProbe' ? ['cfg', 'on', 'id', 'acc'] : [];
    const compile = () => (name === 'pageHook' ? new Function('window', body)
      : new AsyncFunction('timeoutMs', 'marker', ...(phased ? ['phase'] : []), ...extra, body));
    assert.doesNotThrow(compile, name);
  }
});

test('pageHook: console.error, uncaught errors, resource errors, rejections and CSP are counted and posted', () => {
  const { win, posted, listeners, logged, fire } = fakeWindow();
  new Function('window', rawString('pageHook'))(win);
  assert.ok(win.__rigSelfTest, 'state object installed');
  assert.equal(listeners.error[0].capture, true, 'error listener in the capture phase (resource errors do not bubble)');

  win.console.error('engine', { a: 1 }, new Error('boom'));
  assert.equal(logged.length, 1, 'the original console.error still runs');
  const uncaught = { target: win, message: 'ReferenceError: x is not defined', filename: 'rig://app/js/main.js' };
  fire('error', { ...uncaught, lineno: 7 });
  fire('error', { target: { src: 'rig://app/js/missing.js' } });
  fire('unhandledrejection', { reason: new Error('nope') });
  fire('securitypolicyviolation', { violatedDirective: 'script-src', blockedURI: 'https://example.invalid/x.js' });

  assert.equal(win.__rigSelfTest.count, 5);
  assert.deepEqual(posted.map((p) => p.kind), ['console.error', 'error', 'resource', 'unhandledrejection', 'csp']);
  assert.match(posted[0].text, /^engine \{"a":1\} Error: boom/);
  assert.match(posted[1].text, /ReferenceError: x is not defined @ rig:\/\/app\/js\/main\.js:7/);
  assert.equal(posted[2].text, 'rig://app/js/missing.js');
  assert.match(posted[3].text, /nope/);
  assert.equal(posted[4].text, 'script-src https://example.invalid/x.js');
  assert.ok(posted.every((p) => p.text.length <= 400));
});

test('pageHook: inert without the rigSelfTest handler (the normal app) and installs once', () => {
  const plain = fakeWindow({ handler: false });
  const before = plain.win.console.error;
  new Function('window', rawString('pageHook'))(plain.win);
  assert.equal(plain.win.__rigSelfTest, undefined);
  assert.equal(plain.win.console.error, before, 'console.error untouched');
  assert.equal(Object.keys(plain.listeners).length, 0);

  const t = fakeWindow();
  const hook = new Function('window', rawString('pageHook'));
  hook(t.win);
  hook(t.win); // a second injection (reload into the same window object) must not double-count
  t.win.console.error('once');
  assert.equal(t.posted.length, 1);
  assert.equal(t.listeners.error.length, 1);
});

test('pageHook: a huge or unprintable argument cannot break console.error', () => {
  const { win, posted } = fakeWindow();
  new Function('window', rawString('pageHook'))(win);
  const cyclic = {};
  cyclic.self = cyclic;
  win.console.error('x'.repeat(5000), cyclic);
  assert.equal(posted.length, 1);
  assert.ok(posted[0].text.length <= 400);
});

const probe = (name, args) => {
  const body = rawString(name);
  return (win) => new AsyncFunction('window', 'document', 'navigator', ...Object.keys(args), body)(
    win, { visibilityState: 'visible' }, { userAgent: 'node-test' }, ...Object.values(args));
};

test('bootProbe: describes a booted page (real store, a BridgeEngine-named engine)', async () => {
  class BridgeEngine {}
  const store = makeStore();
  const win = { __rig: { ready: Promise.resolve(), store, engine: new BridgeEngine() } };
  const out = JSON.parse(await probe('bootProbe', { timeoutMs: 2000 })(win));
  assert.equal(out.phase, 'ok');
  assert.equal(out.readyError, null);
  assert.equal(out.store, true);
  assert.equal(out.schema, SCHEMA);
  assert.equal(out.schema, 2, 'the self-test checks schema 2 (CLAUDE.md: SCHEMA = 2)');
  assert.ok(out.songs > 0, 'factory songs seeded');
  assert.equal(out.pristine, true);
  assert.ok(['ok', 'fresh'].includes(out.loadStatus), out.loadStatus);
  assert.equal(out.engineKind, 'BridgeEngine');
  assert.equal(out.visibility, 'visible');
});

test('bootProbe: a rejected __rig.ready, a page that never sets __rig, and a ready that never settles', async () => {
  const rej = { __rig: { ready: Promise.reject(new Error('audio start failed')), store: makeStore(), engine: {} } };
  rej.__rig.ready.catch(() => {});
  const a = JSON.parse(await probe('bootProbe', { timeoutMs: 2000 })(rej));
  assert.equal(a.phase, 'rejected');
  assert.equal(a.readyError, 'audio start failed');
  assert.equal(a.engineKind, 'Object', 'a Web Audio / plain engine is told apart from BridgeEngine');

  const t0 = Date.now();
  const b = JSON.parse(await probe('bootProbe', { timeoutMs: 300 })({}));
  assert.equal(b.phase, 'no-__rig');
  assert.ok(Date.now() - t0 < 2000);

  const never = { __rig: { ready: new Promise(() => {}), store: null } };
  const c = JSON.parse(await probe('bootProbe', { timeoutMs: 300 })(never));
  assert.equal(c.phase, 'timeout');
  assert.equal(c.store, false);
});

test('shellProbe (lane N0): the injected native shell after the controller merged its quit hook', async () => {
  const { win } = loadShell({ handlers: { getInfo: () => ({ version: '2.0.0', build: '1', shell: 'native' }) } });
  win.rig.onMenu(() => {}); // controller.start's onMenu
  Object.assign(win.__rigShell, { recording: () => false, library: () => null }); // controller installShellHook
  const out = JSON.parse(await probe('shellProbe', {})(win));
  assert.deepEqual(out, { shell: 'native', isElectron: false, platform: 'macos', menuOwnsShortcuts: false, menu: true,
    menuReady: true, merged: true, version: '2.0.0', infoError: null });

  const replaced = loadShell({ handlers: { getInfo: () => ({ error: 'shell gone' }) } }).win;
  replaced.__rigShell = { recording: () => false, library: () => null }; // the pre-N0 Electron-style replace
  const bad = JSON.parse(await probe('shellProbe', {})(replaced));
  assert.equal(bad.menu, false, 'a replaced __rigShell is caught (menu gone)');
  assert.equal(bad.version, null);
  assert.equal(bad.infoError, 'shell gone');

  const none = JSON.parse(await probe('shellProbe', {})({}));
  assert.equal(none.shell, null);
  assert.equal(none.infoError, 'no getInfo');
});

test('fixture: a 1.x Electron rotation backup that RigBackups accepts', () => {
  const files = fs.readdirSync(fixtureDir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files, ['rig-20261101-120000.json', 'rig-20261201-120000.json']);
  // RigBackups.nameRE and origin(of:) in RigLibrary.swift
  for (const f of files) assert.match(f, /^rig-\d{8}-\d{6}(-\d+)?\.json$/);
  assert.equal(servedFixture(), files[0], 'the good, older file is the one latestAnywhere serves');
  const text = fs.readFileSync(path.join(fixtureDir, files[0]), 'utf8');
  const m = /^\{"origin":"([^"]+)"/.exec(text.slice(0, 200));
  assert.equal(m && m[1], 'http://127.0.0.1:8438');
  const doc = JSON.parse(text);
  assert.equal(doc.schema, 1, 'a schema-1 (1.x) library, so the import also runs migrate()');
  for (const id of doc.songOrder) assert.equal(doc.songs[id].patch.slots.length, 4, '1.x songs have 4 slots');
  assert.ok(text.length < 16 * 1024 * 1024, 'RigBackups.maxBytes');
});

test('migration: the fixture through store.importJSON (as importLatestBackup does), then importProbe', async () => {
  const marker = swiftConst('defaultMarker');
  const file = servedFixture();
  const text = fs.readFileSync(path.join(fixtureDir, file), 'utf8');
  const store = makeStore();
  const win = { __rig: { store } };

  const before = JSON.parse(await probe('importProbe', { marker, timeoutMs: 150 })(win));
  assert.equal(before.hit, false, 'the factory library does not have the marker song');
  assert.equal(before.pristine, true);

  const r = store.importJSON(text, { replace: true });
  assert.equal(r.ok, true, r.error);
  const after = JSON.parse(await probe('importProbe', { marker, timeoutMs: 1000 })(win));
  assert.equal(after.hit, true);
  assert.equal(after.schema, 2, 'migrated to SCHEMA 2');
  assert.equal(after.songs, 2);
  assert.equal(after.pristine, false);
  assert.ok(after.generation >= 1);
  const st = store.get();
  for (const id of st.songOrder) assert.equal(st.songs[id].patch.slots.length, 4, 'schema-1 songs keep their 4 slots');
  assert.equal(st.setlistOrder.length, 1);
});

test('fixture (review E5 item 3): the newer rotation file is truncated; served, it would fail the migration step',
  () => {
    const newest = fs.readdirSync(fixtureDir).filter((f) => f.endsWith('.json')).sort().at(-1);
    assert.notEqual(newest, servedFixture());
    const text = fs.readFileSync(path.join(fixtureDir, newest), 'utf8');
    assert.throws(() => JSON.parse(text), SyntaxError, 'not JSON: the Swift JSONSerialization check skips it');
    const good = fs.readFileSync(path.join(fixtureDir, servedFixture()), 'utf8');
    assert.ok(good.startsWith(text), 'a cut-off copy of the good file (a write interrupted half-way)');
    const store = makeStore();
    const r = store.importJSON(text, { replace: true });
    assert.equal(r.ok, false, 'importLatestBackup would refuse it, and the marker would never arrive');
    assert.equal(store.pristine, true);
  });

test('RigBackups constants track the JS side: maxSchema = store SCHEMA, keepLibrary = main.js BACKUPS_KEEP', () => {
  const lib = fs.readFileSync(path.join(root, 'native/apple/Sources/Shared/RigLibrary.swift'), 'utf8');
  const num = (name) => Number((new RegExp(`static let ${name} = (\\d+)`).exec(lib) || [])[1]);
  assert.equal(num('maxSchema'), SCHEMA);
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.equal(num('keepLibrary'), Number(/const BACKUPS_KEEP = (\d+);/.exec(main)[1]));
  assert.match(lib, /prune\(dir, prefix: nil, keep: keepLibrary\)/);
});

test('importProbe: waits for the import to land', async () => {
  const marker = swiftConst('defaultMarker');
  const file = servedFixture();
  const text = fs.readFileSync(path.join(fixtureDir, file), 'utf8');
  const store = makeStore();
  setTimeout(() => store.importJSON(text, { replace: true }), 250);
  const out = JSON.parse(await probe('importProbe', { marker, timeoutMs: 3000 })({ __rig: { store } }));
  assert.equal(out.hit, true);
});

test('packsProbe (lane N1): its pack files are valid songs; Rescan, Song bank and Add to library on the real store',
  async () => {
    const store = makeStore();
    const out = JSON.parse(await probe('packsProbe', { phase: 'export', timeoutMs: 2000 })({
      __rig: { store, controller: { rescanPatchPacks() {} } },
    }));
    assert.deepEqual(Object.keys(out.files).sort(), ['N1 Auto \u00c4/songs/auto song.json', 'N1 Bank/pack.json',
      'N1 Bank/songs/bank 1.json', 'N1 Bank/songs/bank 2.json']);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-selftest-packs-'));
    try {
      for (const [rel, text] of Object.entries(out.files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
      }
      // the reference scanner (rig_hostkit, which the Mac app runs, matches it byte for byte: test/unit/hostkit)
      const { scanUserPatches } = createRequire(import.meta.url)(path.join(root, 'server.js'));
      let entries = [];
      let errors = [];
      const bank = () => entries.filter((e) => e.mode === 'bank')
        .map((e) => ({ packId: e.packId, title: (e.bank && e.bank.title) || e.song.name }));
      const controller = {
        async rescanPatchPacks() {
          const j = JSON.parse(JSON.stringify(await scanUserPatches([dir])));
          entries = j.patches;
          errors = j.errors;
          return { ...store.topUpPacks(entries), errors };
        },
        patchPacks: () => ({ songs: entries.length, packs: 2, bankSongs: bank().length, bank: bank(), errors }),
        addFromBank: (id) => store.addPackSong(entries.find((e) => e.packId === id)),
      };
      const fetch = async () => ({ ok: true, json: async () => ({ userPatches: true, features: ['user-patches'] }) });
      const r = JSON.parse(await probe('packsProbe', { phase: 'check', timeoutMs: 2000 })({
        __rig: { store, controller }, fetch,
      }));
      assert.deepEqual([r.userPatches, r.songs, r.bankSongs, r.autoInLibrary, r.addOk, r.addedName, r.errors],
        [true, 3, 2, true, true, 'N1 bank one', []]);
      assert.deepEqual(r.bank.sort(), ['N1 bank one', 'N1 bank two']);
      assert.equal(r.added, 1, 'the auto song, once');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

test('samplesProbe (lane N2): a valid pack with a real WAV; Rescan, the picker, slot 0 on it until decoded', async () => {
  const store = makeStore();
  const win = { btoa: (x) => Buffer.from(x, 'latin1').toString('base64') };
  const fakeEngine = { listInstruments: () => [], cache: { has: () => false }, registry: { samplers: new Map() } };
  const out = JSON.parse(await probe('samplesProbe', { phase: 'export', timeoutMs: 2000 })({
    ...win, __rig: { store, engine: fakeEngine, controller: { rescanUserSamples() {} } },
  }));
  assert.deepEqual(Object.keys(out.files).sort(), ['N2 Keys \u00dc/c 4/C4.wav', 'N2 Keys \u00dc/manifest.json']);
  const wav = Buffer.from(out.files['N2 Keys \u00dc/c 4/C4.wav'], 'base64');
  assert.equal(wav.toString('latin1', 0, 4), 'RIFF');
  assert.equal(wav.toString('latin1', 8, 16), 'WAVEfmt ');
  assert.deepEqual([wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)], [1, 48000, 16]);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  let peak = 0;
  for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  assert.ok(peak > 15000 && peak <= 16000, `sine peak ${peak}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-selftest-samples-'));
  try {
    for (const [rel, b64] of Object.entries(out.files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), Buffer.from(b64, 'base64'));
    }
    // the reference scanner (rig_hostkit matches it: test/unit/hostkit/samples-parity.test.mjs)
    const { scanUserSamples } = createRequire(import.meta.url)(path.join(root, 'server.js'));
    const scan = await scanUserSamples([dir], 'T');
    assert.deepEqual([scan.instruments.map((i) => i.id), scan.errors], [['n2-selftest-keys'], []]);
    assert.equal(scan.instruments[0].name, 'N2 self-test keys \u00dc');

    // check: a controller whose rescan "loads" the sampler; decoding lands 120 ms after slot 0 names it
    const ID = 'user:n2-selftest-keys';
    const url = 'native-sample:' + ID;
    let loadedAt = Infinity;
    const engine = {
      listInstruments: () => [{ ref: { type: 'sampler', id: ID }, group: 'My Samples' }],
      cache: { has: (u) => u === url && Date.now() >= loadedAt, failed: new Set() },
      registry: { samplers: new Map([[ID, { layers: [{ samples: [{ url, midi: 60 }] }] }]]) },
    };
    const controller = {
      status: { loading: false },
      async rescanUserSamples() { return { count: 1, reloaded: true, errors: [] }; },
    };
    store.subscribe(() => {
      if (store.currentSong().patch.slots[0].instrument.id === ID && loadedAt === Infinity) loadedAt = Date.now() + 120;
    });
    const r = JSON.parse(await probe('samplesProbe', { phase: 'check', timeoutMs: 3000 })({
      __rig: { store, engine, controller },
    }));
    assert.deepEqual([r.rescanned, r.count, r.reloaded, r.errors, r.listed, r.group, r.decoded, r.failed, r.slot0],
      [true, 1, true, [], true, 'My Samples', true, false, ID]);
    const song = store.currentSong();
    assert.equal(song.patch.slots[0].gain, 1);
    for (const [i, sl] of song.patch.slots.entries()) if (i > 0 && sl) assert.equal(sl.gain, 0, `slot ${i} muted`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('filesProbe (lane N3, E2): records, saves through saveText, tries a blob: page load, clicks an in-page and '
  + 'handOff\'s marked <a download>, then stops the recording', async () => {
  let rec = false;
  const saves = [];
  const clicks = [];
  const { win } = loadShell({
    handlers: { saveFile: (b) => {
      saves.push(b);
      return { saved: true, name: b.name, path: `/tmp/Saves/${b.name}` };
    } },
    pre: (w) => {
      w.addEventListener = () => {};
      w.URL = URL;
      w.Blob = Blob;
      w.location = { href: 'rig://app/index.html' };
    },
  });
  win.__rig = { controller: { record: async () => { rec = !rec; return { ok: true }; } } };
  win.__rigShell.recording = () => rec;
  const body = { append: (a) => { a.inPage = true; }, contains: () => false };
  const document = {
    body,
    createElement: (tag) => {
      const a = { tag, inPage: false, attrs: {}, style: {}, remove() { this.inPage = false; } };
      a.setAttribute = (n, v) => { a.attrs[n] = v; };
      a.click = () => clicks.push({ tag, href: a.href, download: a.download, inPage: a.inPage,
        handoff: 'data-rig-handoff' in a.attrs, hidden: a.style.display === 'none',
        afterPageLoad: /^blob:/.test(win.location.href) });
      return a;
    },
  };
  const run = new AsyncFunction('window', 'document', 'timeoutMs', rawString('filesProbe'));
  const out = JSON.parse(await run(win, document, 3000));
  assert.equal(out.probeError, undefined, out.probeError);
  assert.equal(out.recStarted, true);
  assert.equal(out.stillRecording, true, 'the fake page never navigated');
  assert.equal(rec, false, 'the probe stops its recording');
  assert.equal(out.text, 'N3 self-test é ü — \u{1f4a1}\n{"schema":2}\n');
  assert.deepEqual(saves.map((b) => [b.m, b.name, b.text]), [['saveFile', 'N3 self-test é.json', out.text]]);
  assert.deepEqual(out.save, { saved: true, name: 'N3 self-test é.json', path: '/tmp/Saves/N3 self-test é.json' });
  // E2: both anchors in the page; the WKDownload one is handOff's shape (marked, hidden), and both come after the
  // blob: page load, so no later navigation can stop the download's
  assert.deepEqual(clicks.map((c) => [c.tag, c.download, c.inPage, /^blob:/.test(c.href), c.handoff, c.hidden,
    c.afterPageLoad]),
  [['a', 'N3 click.json', true, true, false, false, true], ['a', 'N3 download.json', true, true, true, true, true]]);
  assert.equal(out.samePageAfter, true);
  assert.match(out.href1, /^blob:/, 'it tried a plain blob: page load (Swift cancels it; the step checks webView.url)');
  assert.equal(out.samePage, true);
  assert.deepEqual(out.fileWarns, [], 'n3-skeptic F4: no listener warnings recorded');
  assert.equal(typeof win.console.warn, 'function');
  // the names the Swift step reads back
  for (const n of ['N3 self-test \\u{e9}.json', 'N3 click.json', 'N3 download.json']) {
    assert.ok(swift.includes(`appendingPathComponent("${n}")`), n);
  }
});

test('appProbe (lane N5): flags and the menu listener, record / recording, the visibility watch and timer',
  async () => {
  const { win } = loadShell({
    config: { platform: 'macos', menuOwnsShortcuts: true, keepsAwake: true },
    pre: (w) => {
      const et = new EventTarget();
      w.addEventListener = et.addEventListener.bind(et);
      w.dispatchEvent = et.dispatchEvent.bind(et);
      w.CustomEvent = CustomEvent;
    },
  });
  let rec = false;
  win.__rig = { controller: { record: async () => { rec = !rec; } } };
  Object.assign(win.__rigShell, { recording: () => rec, library: () => null, stopRecording: () => null });
  const run = (args) => probe('appProbe', args)(win).then(JSON.parse);
  const flags = await run({ phase: 'flags' });
  assert.deepEqual(flags, { phase: 'flags', menuOwnsShortcuts: true, keepsAwake: true, quitQuery: true,
    quitStop: true, windowVisible: true, stopRecording: true, listening: true });
  win.__rigShell.menu('panic');
  assert.deepEqual((await run({ phase: 'menu' })).seen, ['panic']);
  assert.deepEqual(await run({ phase: 'record', timeoutMs: 500 }), { phase: 'record', recording: true });
  assert.deepEqual(await run({ phase: 'record', timeoutMs: 500 }), { phase: 'record', recording: true },
    'already recording: not toggled off');
  assert.deepEqual(await run({ phase: 'recording' }), { phase: 'recording', recording: true });
  const watch = await run({ phase: 'watch' });
  assert.equal(watch.visibility, 'visible');
  win.__rigShell.windowVisible(false);
  await new Promise((r) => setTimeout(r, 350));
  const read = await run({ phase: 'read', since: watch.t });
  assert.deepEqual(read.events.map((e) => e.visible), [false]);
  assert.ok(read.ticks >= 2 && read.ticks <= 4, `ticks ${read.ticks}`);
  assert.deepEqual(await run({ phase: 'stop' }), { phase: 'stop', stopped: true });
  const none = JSON.parse(await probe('appProbe', { phase: 'flags' })({}));
  assert.equal(none.listening, false);
  assert.equal(none.menuOwnsShortcuts, null);
});

test('menubarProbe (lane N7): the page members, the bus-command log (one listener), the controller view, the timer',
  async () => {
    const { win } = loadShell({ handlers: {} });
    const ctl = new EventTarget();
    ctl.status = { popoverOpen: true, lowResource: true, windowVisible: false };
    win.__rig = { controller: ctl, store: { get: () => ({ settings: { currentSongId: 'factory:still' } }) } };
    const run = (args) => probe('menubarProbe', { since: 0, ...args })(win).then(JSON.parse);
    const listen = await run({ phase: 'listen' });
    assert.deepEqual(listen, { phase: 'listen', listening: true, setMenuBarMode: true, busPump: true });
    await run({ phase: 'listen' }); // the hidden step listens again: a new list, not a second listener
    const t0 = Date.now();
    ctl.dispatchEvent(new CustomEvent('bus-command', { detail: { v: 1, type: 'hello' } }));
    ctl.dispatchEvent(new CustomEvent('bus-command', { detail: { v: 1, type: 'selectMode', id: 'x' } }));
    const read = await run({ phase: 'read', since: t0 });
    assert.deepEqual(read.cmds.map((c) => c.type), ['hello', 'selectMode']);
    assert.ok(read.cmds.every((c) => c.t >= t0));
    assert.deepEqual({ ...read, cmds: undefined }, { phase: 'read', cmds: undefined, current: 'factory:still',
      popoverOpen: true, lowResource: true, windowVisible: false });
    const tm = await run({ phase: 'timer' });
    await new Promise((r) => setTimeout(r, 350));
    const tk = await run({ phase: 'ticks', since: tm.t });
    assert.ok(tk.ticks >= 2 && tk.ticks <= 4, `ticks ${tk.ticks}`);
    assert.equal(tk.visibility, 'visible');
    const bare = JSON.parse(await probe('menubarProbe', { phase: 'listen', since: 0 })({}));
    assert.equal(bare.listening, false);
  });

test('menubarProbe (N7 CI follow-up): pubwatch logs rig.busPublish on the page clock (one wrapper), flush pumps once',
  async () => {
    const got = [];
    const { win } = loadShell({ handlers: { busPublish: (b) => (got.push(b.json), { ok: true, seq: got.length }) } });
    let pumps = 0;
    win.__rigShell.busPump = () => (pumps++, true);
    win.__rig = { controller: new EventTarget() };
    const run = (args) => probe('menubarProbe', { since: 0, ...args })(win).then(JSON.parse);
    assert.deepEqual(await run({ phase: 'pubwatch' }), { phase: 'pubwatch', watching: true });
    await run({ phase: 'pubwatch' }); // trailing() watches once per step; a second call: a new list, one wrapper
    const t0 = Date.now();
    const reply = await win.rig.busPublish(JSON.stringify({ v: 1, master: 0.21 }));
    assert.deepEqual(plain(reply), { ok: true, seq: 1 }, 'the shell still gets the call and answers it');
    await win.rig.busPublish('{"v":1,"master":0.22}');
    await win.rig.busPublish('not json');
    assert.equal(got.length, 3);
    const pubs = (await run({ phase: 'pubs', since: t0 })).pubs;
    assert.deepEqual(pubs.map((p) => p.master), [0.21, 0.22, null]);
    assert.ok(pubs.every((p) => p.t >= t0));
    assert.deepEqual((await run({ phase: 'pubs', since: Date.now() + 1000 })).pubs, []);
    const fl = await run({ phase: 'flush' });
    assert.equal(fl.flushed, true);
    assert.ok(fl.t >= t0);
    assert.equal(pumps, 1);
    const bare = JSON.parse(await probe('menubarProbe', { phase: 'flush', since: 0 })({}));
    assert.equal(bare.flushed, false);
  });

test('miniProbe (lane N7): the popover page waits for a state, selects through its bus, a forged via is refused',
  async () => {
    const relay = createRelay({ deliver: () => {}, openMain: () => {}, push: () => {} });
    const { win } = loadMini({ handlers: { miniCommand: (b) => relay.command(b.json), miniLastState: () => null } });
    const modes = [{ id: 'a' }, { id: 'b' }];
    const view = { state: null, bus: { transport: { publish: 'none', commands: 'none', subscribe: 'rig',
      command: 'rig' }, command: (c) => {
      setTimeout(() => { view.state = { current: { id: c.id }, modes }; }, 60); // the state comes back later
      return true;
    } } };
    win.__mini = view;
    setTimeout(() => { view.state = { current: { id: 'a' }, modes }; }, 50);
    win.__rigShell.miniState('{"v":1}', 3);
    const run = (args) => probe('miniProbe', { timeoutMs: 1000, id: '', ...args })(win).then(JSON.parse);
    const first = await run({ phase: 'wait' });
    assert.equal(first.state, true);
    assert.equal(first.current, 'a');
    assert.deepEqual(first.modes, ['a', 'b']);
    assert.deepEqual(first.transport, view.bus.transport);
    assert.equal(first.rigMini, true);
    assert.equal(first.noCore, true, 'no rig handler in the popover');
    assert.equal(first.noPublish, true);
    assert.equal(first.lastSeq, 0, 'nobody subscribed in this fake: no seq taken');
    const sel = await run({ phase: 'select', id: 'b' });
    assert.equal(sel.sent, true);
    assert.equal(sel.arrived, true);
    assert.equal(sel.current, 'b');
    const forged = await run({ phase: 'forge' });
    assert.deepEqual(forged.reply, { error: 'via is set by the relay only' });
    const none = JSON.parse(await probe('miniProbe', { phase: 'wait', timeoutMs: 30, id: '' })({}));
    assert.equal(none.state, false);
  });

test('remoteV2Probe (full remote, step 8): the page’s remote-host, the tier map, the screen lock, Settings calls',
  async () => {
    let host = null;
    const { win, handler } = loadShell({ handlers: {
      remoteAllow: (b) => ({ on: true, v2: true, ok: b.check === 47,
        devices: [{ id: 'd1', tier: b.check === 47 ? 'trusted' : 'control' }] }),
      remoteSetControl: () => ({ on: true, v2: true, ok: true, devices: [{ id: 'd1', tier: 'control' }] }),
      remoteRemove: () => ({ on: true, v2: true, ok: true, devices: [] }),
    } });
    win.__rig = { remoteMac: { get host() { return host; }, on: true },
      store: { get: () => ({ settings: { monoOutput: true } }) } };
    const run = (args) => probe('remoteV2Probe', { phase: '', device: '', check: 0, want: false, ...args })(win)
      .then(JSON.parse);
    setTimeout(() => { host = {}; }, 120); // remote-mac.js starts it a moment after the info push
    const up = await run({ phase: 'host', want: true });
    assert.deepEqual(up, { phase: 'host', mac: true, host: true, on: true, members: true });
    assert.equal((await run({ phase: 'allow', device: 'd1', check: 12 })).ok, false);
    assert.deepEqual(await run({ phase: 'allow', device: 'd1', check: 47 }),
      { phase: 'allow', ok: true, error: null, tier: 'trusted' });
    assert.deepEqual(handler.calls.map((c) => [c.m, c.check]), [['remoteAllow', 12], ['remoteAllow', 47]]);
    assert.deepEqual(await run({ phase: 'tier', device: 'd1' }),
      { phase: 'tier', tier: 'trusted', screenLocked: false, mono: true });
    assert.equal((await run({ phase: 'control', device: 'd1' })).tier, 'control');
    setTimeout(() => win.__rigShell.remoteScreenLocked(true), 60);
    assert.equal((await run({ phase: 'locked', want: true })).screenLocked, true, 'waits for the push');
    assert.deepEqual(await run({ phase: 'remove', device: 'd1' }), { phase: 'remove', ok: true, error: null,
      tier: null });
    host = null;
    assert.equal((await run({ phase: 'host', want: false })).host, false);
    const bare = await probe('remoteV2Probe', { phase: 'tier', device: 'd1', check: 0, want: false })({});
    assert.deepEqual(JSON.parse(bare), { phase: 'tier', tier: null, screenLocked: null, mono: null });
  });

test('remoteV2Probe D52 / D56 phases: playing (waits), chart (the current song\'s text), allowCharts', async () => {
  let state = 'idle';
  const chart = { text: 'old' };
  const { win, handler } = loadShell({ handlers: {
    remoteAllowScope: (b) => ({ on: true, v2: true, ok: b.scope === 'charts', devices: [{ id: b.device,
      tier: 'charts' }] }),
  } });
  win.__rig = {
    controller: { songState: () => ({ state }) },
    store: { get: () => ({ settings: { currentSongId: 's1' }, songs: { s1: { chart } } }) },
    remoteMac: { on: true, host: {} },
  };
  const run = (args) => new AsyncFunction('window', 'document', 'navigator', 'phase', 'device', 'check', 'want',
    rawString('remoteV2Probe'))(win, { visibilityState: 'visible', querySelector: () => null }, {}, args.phase,
    args.device ?? '', args.check ?? 0, args.want ?? false).then(JSON.parse);
  setTimeout(() => { state = 'playing'; }, 80);
  assert.deepEqual(await run({ phase: 'playing' }), { phase: 'playing', songId: 's1', state: 'playing' });
  assert.deepEqual(await run({ phase: 'chart' }), { phase: 'chart', text: 'old' });
  chart.text = 'new';
  assert.deepEqual(await run({ phase: 'chart' }), { phase: 'chart', text: 'new' });
  assert.deepEqual(await run({ phase: 'allowCharts', device: 'd5', check: 47 }), { phase: 'allowCharts', ok: true,
    error: null, tier: 'charts' });
  assert.equal(handler.calls[0].scope, 'charts');
});

test('hotkeysProbe (lane N8): the members, a swap, a press into the bus, press-to-test, pause, the logs', async () => {
  const swaps = [];
  const { win } = loadShell({
    config: { platform: 'macos', menuOwnsShortcuts: true, keepsAwake: true },
    handlers: { hotkeysApply: (b) => {
      swaps.push(b.accs);
      return { states: b.accs.map((a) => (/Banana/.test(a) ? 'invalid' : 'ok')), codes: [], held: 0 };
    } },
  });
  const args = { phase: '', cfg: {}, on: false, id: '', acc: '' };
  const run = (a) => probe('hotkeysProbe', { ...args, ...a })(win).then(JSON.parse);
  const l = await run({ phase: 'listen' });
  assert.deepEqual(l.missing, []);
  assert.equal(l.press, true);
  assert.equal(l.doc, win.__rigShell.hotkeysDoc);
  const keys = { nextSong: 'Control+Alt+Shift+F9', prevSong: 'Control+Alt+Shift+F10',
    panic: 'Control+Alt+Shift+Banana', masterUp: 'A', masterDown: '', nextScene: '', prevScene: '' };
  const set = await run({ phase: 'set', cfg: { on: true, keys } });
  assert.deepEqual(set.status, { nextSong: 'ok', prevSong: 'ok', panic: 'invalid', masterUp: 'invalid',
    masterDown: 'none', nextScene: 'none', prevScene: 'none' }, 'the self-test\'s `states` expectation');
  assert.equal(win.__rigShell.hotkey(keys.nextSong), 'nextSong');
  const armed = await run({ phase: 'test', id: 'prevSong', acc: keys.prevSong });
  assert.equal(armed.result.ok, true);
  assert.equal(win.__rigShell.hotkey(keys.prevSong), null);
  const read = await run({ phase: 'read' });
  assert.deepEqual(read.bus, ['nextSong']);
  assert.deepEqual(read.tests.map((e) => [e.id, e.fired]), [['prevSong', true]]);
  assert.equal(read.statuses, 1);
  assert.equal((await run({ phase: 'pause', on: true })).status.nextSong, 'paused');
  assert.deepEqual(plain(swaps.at(-1)), []);
  const off = await run({ phase: 'set', cfg: { on: false, keys } });
  assert.ok(Object.values(off.status).every((v) => v === 'off'));
  // n8-skeptic N5: a Bool that arrived as 1 still means true (0: false)
  assert.equal((await run({ phase: 'pause', on: 0 })).status.nextSong, 'off');
  const one = await run({ phase: 'set', cfg: { on: 1, keys } });
  assert.equal(one.status.nextSong, 'ok');
  assert.equal((await run({ phase: 'pause', on: 1 })).status.nextSong, 'paused');
  await run({ phase: 'pause', on: 0 });
  // n8-skeptic S1: 'frame' posts through a subframe's own handler and reports the refusal
  const frameDoc = (handler) => ({ body: { appendChild() {} }, createElement: () => ({ style: {}, remove() {},
    contentWindow: handler ? { webkit: { messageHandlers: { rigShell: handler } } } : {} }) });
  const refusing = { postMessage: () => Promise.reject(new Error('not allowed')) };
  const runIn = (doc, a) => new AsyncFunction('window', 'document', ...Object.keys({ ...args, ...a }),
    rawString('hotkeysProbe'))(win, doc, ...Object.values({ ...args, ...a })).then(JSON.parse);
  assert.deepEqual(await runIn(frameDoc(refusing), { phase: 'frame', acc: keys.nextSong }),
    { phase: 'frame', handler: true, refused: true, error: 'not allowed' });
  assert.deepEqual(await runIn(frameDoc(null), { phase: 'frame', acc: keys.nextSong }),
    { phase: 'frame', handler: false });
  // a page without the members says which are missing (and logs nothing)
  const none = JSON.parse(await probe('hotkeysProbe', { ...args, phase: 'listen' })({}));
  assert.equal(none.missing.length, 8);
  assert.equal(none.press, false);
});

test('samplesDeleteProbe (DELSOUNDS): the list, one delete with two refusals, the Rescan, the list again', async () => {
  const calls = [];
  let list = [{ id: 'user:ds-a', alone: true }, { id: 'user:ds-b', alone: true }];
  const rig = {
    deletableSamples: async () => ({ instruments: list, packs: [] }),
    trashUserSamples: async (ids) => {
      calls.push(ids);
      list = list.filter((x) => x.id !== 'user:ds-a');
      return { ok: false, trashed: [{ id: 'user:ds-a' }], refused: [{ id: 'x' }, { id: 'y' }], errors: [] };
    },
  };
  const controller = { rescanUserSamples: async () => ({ count: 1, reloaded: true }) };
  const out = JSON.parse(await probe('samplesDeleteProbe', { timeoutMs: 2000 })({ rig, __rig: { controller },
    setTimeout }));
  assert.deepEqual(calls, [['user:ds-a', '../N2 Keys \u00dc', '/etc']]);
  assert.deepEqual(out.before, ['user:ds-a:true', 'user:ds-b:true']);
  assert.deepEqual(out.after, ['user:ds-b:true']);
  assert.equal(out.reloaded, true);
  assert.equal(out.result.trashed[0].id, 'user:ds-a');
  const none = JSON.parse(await probe('samplesDeleteProbe', { timeoutMs: 10 })({ __rig: {} }));
  assert.match(none.error, /no rig\.deletableSamples/);
});

test('PL8 S1: every check goes through RigSelfTestCI.policy, and its list names the rows that exist', () => {
  // PL8B (skeptic R2-3): the timed page rows and the gate; page-hold-plugins (holdRow) times no WebKit work and stays
  // required (R1-3: unless the page step is not run, below)
  // the policy itself is unit-tested in swift-unit (native/apple/tests/plugins/selftest-ci.swift); this is the wiring
  const body = /func check\(_ name: String[^\n]*\n([\s\S]*?)\n {4}\}\n/.exec(swift);
  assert.ok(body, 'RigSelfTestReport.check not found');
  assert.match(body[1],
    /let \(required, ciReported\) = RigSelfTestCI\.policy\(name, required: asked, notRun: notRun, env: env\)/);
  assert.match(body[1], /"required": required/, 'the check must record the policy\'s required, not the row\'s');
  assert.match(body[1], /if ciReported \{ c\["marker"\] = RigSelfTestCI\.marker \}/);
  const src = (f) => fs.readFileSync(path.join(root, 'native/apple/Sources/Shared', f), 'utf8');
  const ci = /ciReportedRows: Set<String> = \[([\s\S]*?)\]/.exec(src('RigSelfTestCI.swift'));
  assert.ok(ci, 'ciReportedRows not found');
  const listed = [...ci[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const page = src('RigSelfTestPageTasks.swift');
  const rows = ['row', 'govRow', 'floodRow', 'reloadRow'].map((k) => {
    const m = new RegExp(`static let ${k} = "([^"]+)"`).exec(page);
    assert.ok(m, `RigSelfTestPageTasks.${k} not found`);
    return m[1];
  });
  const gate = /static let gateRow = "([^"]+)"/.exec(src('RigSelfTestSetFlow.swift'));
  assert.ok(gate, 'RigSelfTestSetFlow.gateRow not found');
  // 2.2 (PLAYNOTES, REAL22): the play and panel rows, 2.3 (WINDOW, SOUNDS): the window and sounds rows, 2.5
  // (SONGMAKE): the songs row, new on macos-15
  const added = ['RigSelfTestPlay.swift', 'RigSelfTestPanel.swift', 'RigSelfTestWindow.swift',
    'RigSelfTestSounds.swift', 'RigSelfTestSongs.swift', 'RigSelfTestSurround.swift',
    'RigSelfTestAutoUpdate.swift', 'RigSelfTestPacks.swift'].map((f) => {
    const m = /static let row = "([^"]+)"/.exec(src(f));
    assert.ok(m, `${f}: row not found`);
    return m[1];
  });
  assert.deepEqual(listed, [...rows, gate[1], ...added].sort());
  const hold = /static let holdRow = "([^"]+)"/.exec(page);
  assert.ok(hold && !listed.includes(hold[1]), 'page-hold-plugins must stay required on CI (R2-3)');
  // PL8B (skeptic R1-3): the page step skipped for time reports its five rows with notRun, so on CI the hold row is
  // reported like the timed ones (RigSelfTestCI.notRunRows, unit-tested in selftest-ci.swift)
  const stepPage = /private func stepPageTasks\(\) \{([\s\S]*?)\n {4}\}\n/.exec(swift);
  assert.ok(stepPage, 'RigSelfTest.stepPageTasks not found');
  const guard = /guard left > [^\n]* else \{([\s\S]*?)return stepEnd\(\)/.exec(stepPage[1]);
  assert.ok(guard, 'stepPageTasks\' time guard not found');
  assert.match(guard[1], /RigSelfTestPageTasks\.holdRow/);
  assert.match(guard[1], /report\.check\(r, false, notRun: true,/, 'the not-run rows must pass notRun: true (R1-3)');
});

test('REDPL8 R1-7: page-hidden-flood stamps the Mac\'s input with RigSelfTestClock (whole ms)', () => {
  // the stamp's arithmetic is unit-tested in swift-unit (native/apple/tests/plugins/selftest-clock.swift); this is
  // the wiring: the row's `late` is Date.now() minus a RigSelfTestClock.pageStampMs() stamp
  const page = fs.readFileSync(path.join(root, 'native/apple/Sources/Shared/RigSelfTestPageTasks.swift'), 'utf8');
  const stamp = /let (\w+) = RigSelfTestClock\.pageStampMs\(\)/.exec(page);
  assert.ok(stamp, 'the flood sample\'s stamp is not RigSelfTestClock.pageStampMs()');
  const late = new RegExp(`"const late = Date\\.now\\(\\) - \\\\\\(${stamp[1]}\\);`);
  assert.match(page, late, 'late is not Date.now() - the stamp');
  assert.doesNotMatch(page, /timeIntervalSince1970 \* 1000/, 'a fractional ms stamp is back in RigSelfTestPageTasks');
});

test('PL8B R1-1: shape 3 records the governor\'s reading as each act arrives (loadReadings)', async () => {
  const page = fs.readFileSync(path.join(root, 'native/apple/Sources/Shared/RigSelfTestPageTasks.swift'), 'utf8');
  const raw = (name) => {
    const m = new RegExp(`static let ${name} = #"""\\n([\\s\\S]*?)\\n( *)"""#`).exec(page);
    assert.ok(m, `RigSelfTestPageTasks.${name} not found`);
    return m[1].split('\n').map((l) => l.slice(m[2].length)).join('\n');
  };
  // the page side: actLogged reads the hook, then acts; the reading lands in G.log in order
  const order = [];
  const lags = [{ ms: 60, ageMs: 240, outMs: null }, { ms: 60, ageMs: 120, outMs: 60 }];
  const win = {
    __rigShell: {
      pluginAct: async () => { order.push('act'); return { ok: true }; },
      pluginLag: async () => { order.push('lag'); return lags[order.filter((x) => x === 'lag').length - 1]; },
    },
  };
  assert.equal(await new AsyncFunction('window', raw('govSetup'))(win), 'function function');
  const G = win.__pl8gov;
  assert.equal(typeof G.actLogged, 'function', 'govSetup has no actLogged');
  assert.equal(await G.actLogged(), 'ok');
  assert.equal(await G.actLogged(), 'ok');
  assert.deepEqual(order, ['lag', 'act', 'lag', 'act'], 'each reading is taken before its act');
  assert.deepEqual(G.log, lags);
  // the load script starts a fresh log before the load
  assert.match(raw('loadScript'), /G\.log = \[\];\s*\n\s*G\.load\(/);
  // the Swift side: shape 3's acts (during the load and the two after) go through actLogged, and the row records
  // the log as pageHidden.governor.loadReadings
  const shape = /private func shapeLoad\([\s\S]*?\n {4}\}\n/.exec(page);
  assert.ok(shape, 'shapeLoad not found');
  assert.equal((shape[0].match(/\bactLogged \{/g) || []).length, 3, 'shape 3 has 3 act sites, all logged');
  assert.doesNotMatch(shape[0], /(^|[^\w])act \{/, 'a shape 3 act that records no reading');
  assert.match(shape[0], /window\.__pl8gov\.log\]/);
  const logged = /private func actLogged\([\s\S]*?\n {4}\}\n/.exec(page);
  assert.ok(logged, 'RigSelfTestPageTasks.actLogged not found');
  assert.match(logged[0], /page\("return await window\.__pl8gov\.actLogged\(\);"\)/);
  assert.match(page, /"loadReadings": readings\.map/);
});
