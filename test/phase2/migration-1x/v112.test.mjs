// MAINMERGE (RELEASE-CHECKLIST-2.0 C5): a Worship Rig 1.1.2 library comes into 2.0 with what 1.1.2 added.
// 1.1.2 (DECISIONS D44, main 915f496 / 5473b04, tag v1.1.2) changed two things a library can hold:
//   - settings.dynamicRange (Range) up to 6× (was 3×), device-local, in localStorage and in the D11 block;
//   - Fit to my touch puts `top` at the 90th percentile of the hard notes: a curve {shape, min, max, top} in
//     settings.keyboards.<name>.touch (the same shape as 1.1.0, with a different top).
// 2.0 dropped Fit to my touch (D47) but plays 1.x curves as before, and took 1.1.2's Range rule as is (TOUCH, D43).
// Two sources, both 1.1.2's own code: the fixtures in test/fixtures/library-1x/v1.1.2 (tools/gen-library-1x-
// fixtures.mjs on `git archive v1.1.2`, through its real UI; `touch112` fits through Settings › Your keyboards), and
// 1.1.2's store and touch-curve modules (`git archive v1.1.2 app/js`) run here for shapes a UI can't make (a value
// between the steps, an unknown keyboard field) and for the sound law.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createStore, memoryStorage, migrate, readDeviceSettings, DEVICE_SETTINGS_KEY, DEVICE_BLOCK_SETTINGS, STORAGE_KEY,
  SCHEMA,
} from '../../../app/js/store.js';
import * as T2 from '../../../app/js/shared/touch-curve.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { fakeEngine, fakeTimers, fakeDoc, tick } from '../../phase1/shell/helpers.mjs';
import { ROOT, manifests, fixture, electronHost, writeAged, rotationName, tmpDir, plain, jsonDiff } from './lib.mjs';

const REF = 'v1.1.2';
const hasTag = spawnSync('git', ['-C', ROOT, 'rev-parse', '--verify', '--quiet', `${REF}^{commit}`]).status === 0;
const skipCode = hasTag ? false : `needs tag ${REF} (git fetch origin tag ${REF})`;
const f112 = (name, form) => fixture(REF, `${name}.${form}.json`);
const blockOf = (text) => JSON.parse(text)[DEVICE_SETTINGS_KEY];
const S = (store) => store.get().settings;

let dir = null;
let S112 = null; // 1.1.2's store.js
let T112 = null; // 1.1.2's shared/touch-curve.js
const dirs = [];
let savedLocation;
before(async () => {
  savedLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin: 'rig://app' }, configurable: true, writable: true });
  if (skipCode) return;
  dir = tmpDir('v112');
  const r = spawnSync('bash', ['-c', `git -C "${ROOT}" archive ${REF} app/js | tar -x -C "${dir}"`]);
  assert.equal(r.status, 0, String(r.stderr));
  S112 = await import(path.join(dir, 'app/js/store.js'));
  T112 = await import(path.join(dir, 'app/js/shared/touch-curve.js'));
});
after(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  if (savedLocation) Object.defineProperty(globalThis, 'location', savedLocation);
  else delete globalThis.location;
});

let ids = 0;
const opts = (extra = {}) => ({
  storage: memoryStorage(), idGen: (p) => `${p}-v112-${++ids}`, requestIdle: null, warn: () => {}, autoFlush: false,
  ...extra,
});

// ================================================================================================ the fixtures
test('1.1.2 fixtures: from tag v1.1.2 through its UI; Fit to my touch top = the hardest note, Range 6×', () => {
  const m = manifests().find((x) => x.ref === REF);
  assert.ok(m, 'test/fixtures/library-1x/v1.1.2');
  assert.deepEqual(m.source, { kind: 'git archive', ref: REF });
  if (hasTag) {
    const tag = spawnSync('git', ['-C', ROOT, 'rev-parse', `${REF}^{commit}`], { encoding: 'utf8' }).stdout.trim();
    assert.equal(m.commit, tag);
  }
  assert.deepEqual(Object.keys(m.scenarios).sort(), ['devices', 'pristine', 'rich', 'touch112']);
  const d = m.scenarios.touch112.detail;
  // 6 hard notes 85…110: median 99 (1.1.1's top), 90th percentile 110 (1.1.2's)
  assert.match(d.result, /hard around 99\b/);
  assert.match(d.result, /your hardest \(110\) reach full volume/);
  assert.deepEqual(d.computer, { touch: { shape: 1.46, min: 0, max: 1, top: 110 } });
  assert.equal(d.fp10.top, 118, 'fitTouch p90 of 96…118');
  assert.equal(d.max, '6', 'the Range slider ends at 6×');
  assert.equal(d.dynamicRange, 6);
  // localStorage holds them in the library's settings; backups and (toggle on) exports in the D11 block only
  const local = JSON.parse(f112('touch112', 'localstorage'));
  assert.equal(local.schema, 1);
  assert.equal(local.settings.dynamicRange, 6);
  assert.deepEqual(local.settings.keyboards, {
    '@computer': d.computer, 'Roland Digital Piano': { touch: d.fp10, remember: true } });
  for (const form of ['backup', 'export']) {
    const doc = JSON.parse(f112('touch112', form));
    assert.equal('dynamicRange' in doc.settings || 'keyboards' in doc.settings, false, `${form}: S3`);
    const b = doc[DEVICE_SETTINGS_KEY];
    assert.equal(b.v, 1);
    assert.deepEqual(Object.keys(b.settings).sort(), [...DEVICE_BLOCK_SETTINGS].filter((k) => k in b.settings).sort());
    assert.equal(b.settings.dynamicRange, 6, form);
    assert.deepEqual(b.settings.keyboards, local.settings.keyboards, form);
  }
});

// ================================================================================================ localStorage
test('2.0 opens a 1.1.2 localStorage library (same Chrome origin): Range 6× and both fitted curves exactly', () => {
  for (const name of ['touch112', 'devices', 'rich']) {
    const text = f112(name, 'localstorage');
    const raw = JSON.parse(text);
    const storage = memoryStorage({ [STORAGE_KEY]: text });
    const s = createStore(opts({ storage, debounceMs: 0 }));
    assert.equal(s.loadInfo.status, 'ok', name);
    assert.equal(s.loadInfo.migratedFrom, 1, name);
    assert.equal(storage.getItem(s.loadInfo.migrationBackupKey), text, `${name}: the 1.1.2 text is kept first`);
    assert.equal(S(s).dynamicRange, raw.settings.dynamicRange, `${name}: not clamped`);
    assert.deepEqual(S(s).keyboards, raw.settings.keyboards, name);
    // field by field, only the schema number differs (unknown fields kept: rich has them on song/slot/settings/meta)
    assert.deepEqual(jsonDiff(raw, plain(s.get())).filter((x) => !x.startsWith('schema:')), [], name);
    s.set('settings.view', 'edit');
    assert.equal(s.persistNow(), true);
    s.dispose();
    const saved = JSON.parse(storage.getItem(STORAGE_KEY));
    assert.equal(saved.schema, SCHEMA);
    assert.equal(saved.settings.dynamicRange, raw.settings.dynamicRange);
    const again = createStore(opts({ storage }));
    assert.equal(again.loadInfo.status, 'ok');
    assert.deepEqual(S(again).keyboards, raw.settings.keyboards, `${name}: after a 2.0 save and reload`);
    again.dispose();
  }
  const fx = JSON.parse(f112('touch112', 'localstorage'));
  const once = migrate(plain(fx));
  assert.deepEqual(migrate(plain(once)), once, 'idempotent');
});

// ================================================================================================ D11 block
test('a 1.1.2 backup / export: the D11 block reads with nothing dropped; Range 6× and the curves are applied', () => {
  for (const form of ['backup', 'export']) {
    const s = createStore(opts());
    const r = s.importJSON(f112('touch112', form), { replace: true });
    assert.equal(r.ok, true, r.error);
    const d = readDeviceSettings(r.deviceSettings);
    assert.deepEqual(d.dropped, [], form);
    assert.equal(d.settings.dynamicRange, 6, `${form}: kept at 6, not 3`);
    const w = s.applyDeviceSettings(d.settings);
    assert.ok(w.applied.includes('dynamicRange') && w.applied.includes('keyboards'), JSON.stringify(w));
    assert.equal(S(s).dynamicRange, 6);
    assert.deepEqual(S(s).keyboards, blockOf(f112('touch112', form)).settings.keyboards);
    assert.equal(DEVICE_SETTINGS_KEY in s.get(), false);
  }
});

test('Electron "Import latest backup" of a 1.1.2 backup brings Range 6× and the fitted curves', async () => {
  const folder = tmpDir('v112-electron');
  dirs.push(folder);
  writeAged(rotationName(folder), fixture('v1.1.0', 'unicode.backup.json'));
  writeAged(rotationName(folder), f112('touch112', 'backup'));
  const host = electronHost(folder);
  const store = createStore(opts());
  const midi = new MidiInput({ nav: null, warn: () => {} });
  const warns = [];
  const ctl = createController({
    store, engine: fakeEngine(), midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: host.rig, timers: fakeTimers(), now: () => 0, locks: null, heartbeat: false, indexedDB: null,
  });
  ctl.addEventListener('warn', (e) => warns.push(e.detail.message));
  await ctl.start();
  await tick();
  const r = await ctl.importLatestBackup();
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.device.dropped, []);
  assert.equal(S(store).dynamicRange, 6);
  assert.deepEqual(S(store).keyboards, blockOf(f112('touch112', 'backup')).settings.keyboards);
  assert.deepEqual(warns.filter((x) => /not valid here/.test(x)), []);
  ctl.dispose?.();
});

// ================================================================================================ 1.1.2's own code
test('1.1.2 store shapes a UI cannot make: any Range it keeps, unknown keyboard fields, a hand-edited 7', {
  skip: skipCode,
}, () => {
  const ranges = [1.05, 2.5, 3, 3.01, 4.37, 5.99, 6];
  for (const range of ranges) {
    const s1 = S112.createStore({ storage: S112.memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
    assert.equal(s1.set('settings.dynamicRange', range), true);
    assert.equal(s1.get().settings.dynamicRange, range, `1.1.2 keeps ${range}`);
    // a keyboard entry with a field 1.1.2 doesn't know (1.1.2 keeps unknown entry fields), and a fitted curve
    const fit = T112.fitTouch([30, 32, 28, 31, 29, 30], [85, 95, 98, 100, 105, 110]);
    s1.setKeyboard('Roland FP-10', { touch: fit.touch, remember: true, futureField: { a: 1 } });
    s1.update((d) => {
      d.settings.someFutureSetting = { on: true };
    });
    const local = JSON.stringify(s1.get());
    const backup = s1.exportJSON({ pretty: false, device: true });
    // localStorage path
    const storage = memoryStorage({ [STORAGE_KEY]: local });
    const s2 = createStore(opts({ storage }));
    assert.equal(s2.loadInfo.status, 'ok');
    assert.equal(S(s2).dynamicRange, range);
    assert.deepEqual(S(s2).keyboards['Roland FP-10'], { touch: fit.touch, remember: true, futureField: { a: 1 } });
    assert.deepEqual(S(s2).someFutureSetting, { on: true }, 'unknown setting kept');
    // D11 block path
    const t = createStore(opts());
    const r = t.importJSON(backup, { replace: true });
    const d = readDeviceSettings(r.deviceSettings);
    assert.deepEqual(d.dropped, []);
    t.applyDeviceSettings(d.settings);
    assert.equal(S(t).dynamicRange, range);
    assert.deepEqual(S(t).keyboards['Roland FP-10'], { touch: fit.touch, remember: true, futureField: { a: 1 } });
  }
  // a hand-edited file past the cap: both versions clamp the same way (to 6), nothing throws
  const hand = JSON.parse(f112('touch112', 'localstorage'));
  hand.settings.dynamicRange = 7;
  assert.equal(S112.migrate(plain(hand)).settings.dynamicRange, 6);
  assert.equal(migrate(plain(hand)).settings.dynamicRange, 6);
  const blk = plain(blockOf(f112('touch112', 'backup')));
  blk.settings.dynamicRange = 7;
  assert.equal(readDeviceSettings(blk).settings.dynamicRange, 6);
});

test('a 1.1.2 Range and curve sound the same in 2.0: velocityDb and touchAt equal 1.1.2\'s bit for bit', {
  skip: skipCode,
}, () => {
  assert.equal(T2.DYN_RANGE.max, T112.DYN_RANGE.max);
  let diff = 0;
  for (const span of [T2.DYN_SPAN_MULTI_DB, T2.DYN_SPAN_SINGLE_DB]) {
    for (let i = 100; i <= 600; i += 1) {
      const r = i / 100;
      for (let k = 0; k <= 1000; k += 5) {
        if (T2.velocityDb(k / 1000, span, r) !== T112.velocityDb(k / 1000, span, r)) diff++;
      }
    }
  }
  assert.equal(diff, 0, 'velocityDb, ranges 1..6');
  for (const r of [1, 1.05, 2.5, 4.37, 6, 7, 'x', null]) {
    assert.equal(T2.validDynRange(r), T112.validDynRange(r), String(r));
  }
  // the fitted curves (2.0 plays a keyboard's `touch` through compileTouch / touchAt when it has no calibration)
  const local = JSON.parse(f112('touch112', 'localstorage'));
  for (const e of Object.values(local.settings.keyboards)) {
    const a = T2.compileTouch(e.touch);
    const b = T112.compileTouch(e.touch);
    for (let v = 0; v <= 127; v++) {
      assert.equal(T2.touchAt(a, v), T112.touchAt(b, v), `${JSON.stringify(e.touch)} @${v}`);
    }
  }
  const c = T2.compileTouch(local.settings.keyboards['@computer'].touch);
  assert.equal(T2.touchAt(c, 110), 1, 'the hardest hard note reaches full');
  assert.ok(T2.touchAt(c, 99) < 1 && T2.touchAt(c, 105) < T2.touchAt(c, 110), 'harder still louder past the median');
  // D47: 2.0 keeps fitTouch exported with the 1.1.0 rule (no UI uses it); a 1.1.2 curve is kept as saved, not re-fit
  assert.equal(T2.fitTouch([30, 32, 28, 31, 29, 30], [85, 95, 98, 100, 105, 110]).touch.top, 99);
});

// ================================================================================== D8: the separate 1.x library
// mainmerge-skeptic: 1.1.1+ (shipped in tag v1.1.2, not the v1.1.1-prep patch downgrade.test.mjs applies) keeps its
// edits in `rig.v1.1x` when `rig.v1` holds a 2.0 library. Chrome on one origin, 2.0 → 1.1.2 → 2.0: the 2.0 library
// is never written by 1.1.2, and 2.0 offers both the 1.x library it upgraded and 1.1.2's separate one in "Restore
// previous library…", each restorable, with the songs made in 1.1.2.
test('2.0 → 1.1.2 → 2.0 in one Chrome origin: 1.1.2 writes only rig.v1.1x; 2.0 lists and restores it', {
  skip: skipCode,
}, () => {
  const storage = memoryStorage({ [STORAGE_KEY]: f112('touch112', 'localstorage') });
  let t = Date.UTC(2026, 11, 1);
  const names = (st) => st.songOrder.map((id) => st.songs[id].name);
  // 1. 2.0 upgrades the 1.1.2 library and is used
  const a = createStore(opts({ storage, now: () => (t += 1000), debounceMs: 0 }));
  a.addSong(null, { name: 'Made in 2.0' });
  assert.equal(a.persistNow(), true);
  a.dispose();
  const v2text = storage.getItem(STORAGE_KEY);
  assert.equal(JSON.parse(v2text).schema, SCHEMA);
  // 2. 1.1.2 (its real store) opens the same origin
  const writes = [];
  const set = storage.setItem;
  storage.setItem = (k, v) => (writes.push(k), set(k, v));
  const b = S112.createStore({ storage, now: () => (t += 1000), idGen: (p) => `${p}-s112-${++ids}`, requestIdle: null,
    warn: () => {}, autoFlush: false, debounceMs: 0 });
  assert.deepEqual(b.loadInfo.newerLibrary, { schema: SCHEMA, key: STORAGE_KEY });
  b.addSong(null, { name: 'Made in 1.1.2' });
  b.persistNow();
  b.dispose();
  storage.setItem = set;
  assert.deepEqual([...new Set(writes)], [`${STORAGE_KEY}.1x`], '1.1.2 writes only its own key');
  assert.equal(storage.getItem(STORAGE_KEY), v2text, 'the 2.0 library byte for byte');
  // 3. back in 2.0: its own library, and both 1.x libraries offered
  const c = createStore(opts({ storage, now: () => (t += 1000), debounceMs: 0 }));
  assert.ok(names(c.get()).includes('Made in 2.0'));
  assert.equal(names(c.get()).includes('Made in 1.1.2'), false);
  const rows = c.keptLibraries();
  const sep = rows.find((e) => e.kind === 'separate');
  const mig = rows.find((e) => e.kind === 'migration');
  assert.ok(sep && sep.restorable && sep.key === `${STORAGE_KEY}.1x` && sep.version === '1.x', JSON.stringify(rows));
  assert.ok(mig && mig.restorable, JSON.stringify(rows));
  assert.equal(c.keepCurrent().ok, true);
  assert.equal(c.restoreKept(sep.key).ok, true);
  assert.ok(names(c.get()).includes('Made in 1.1.2'), 'the 1.1.2 edits come back');
  assert.ok(storage.getItem(sep.key), 'the separate library stays where 1.1.2 reads it');
  c.dispose();
});
