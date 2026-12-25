// Full remote (D49; REMOTE-FULL §4.3, §4.4, §4.7): the shared allowlist (app/js/shared/remote-ops.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIERS, setPathError, HELPERS, MAC_ONLY_HELPERS, ACTIONS, checkArgs, busCommandOf, PAGE_COMMANDS, tierError,
  NAV_SETTINGS, SETTINGS_WRITABLE, TIER_TYPES, cleanValue, setValueOf, DEPTH_MAX, GETS_BY_TIER, shapeReturn,
  HEAVY_OPS, chartsOp, tierRank, CHARTS_HELPERS, CHARTS_FIELDS, ERRORS,
} from '../../../app/js/shared/remote-ops.js';
import { readFileSync } from 'node:fs';
import { DEVICE_LOCAL_SETTINGS, DEFAULT_SETTINGS, createStore, memoryStorage } from '../../../app/js/store.js';
import { commandError } from '../../../app/js/shared/bus.js';

test('every DEVICE_LOCAL_SETTINGS key, nav key, view and other setting is refused; only the allowlist passes', () => {
  for (const k of [...DEVICE_LOCAL_SETTINGS, ...NAV_SETTINGS, 'view', 'midiLearn', 'theme', 'latency',
    ...Object.keys(DEFAULT_SETTINGS)]) {
    if (SETTINGS_WRITABLE.includes(k)) continue;
    assert.equal(setPathError(`settings.${k}`), 'mac-only', k);
    assert.equal(setPathError(`settings.${k}.x`), 'mac-only', `${k}.x`);
  }
  for (const k of DEVICE_LOCAL_SETTINGS) assert.ok(!SETTINGS_WRITABLE.includes(k), k);
  for (const k of NAV_SETTINGS) assert.ok(!SETTINGS_WRITABLE.includes(k), k);
  assert.equal(setPathError('settings.monoOutput'), null);
  assert.equal(setPathError('settings.performLock'), null);
  assert.equal(setPathError('settings'), 'mac-only');
});

test('set paths: canonical song / setlist paths only; aliases and other roots are invalid', () => {
  assert.equal(setPathError('songs.song_abc123.patch.slots.1.gain'), null);
  assert.equal(setPathError('songs.factory:sunday-pad.name'), null);
  assert.equal(setPathError('songs.trial:abc.patch.fx.master.volume'), null);
  assert.equal(setPathError('setlists.set_abc123.name'), null);
  for (const p of ['slots.1.gain', 'master.volume', 'drone.gain', 'song.name', 'fx.reverb.mix', 'songOrder',
    'setlistOrder', 'meta.edited', 'schema', 'songs.x', 'songs', 'setlists.x', '', 'a..b', 'songs.x.__proto__.y',
    'songs.constructor.name', 'songs.x y.name', 'songs.x.name\n', 3, null, `songs.x.${'a'.repeat(300)}`]) {
    assert.equal(setPathError(p), 'invalid', String(p));
  }
});

test('helpers: allowlist matches the store; Mac-only helpers are not in it and exist on the store', () => {
  const s = createStore({ storage: memoryStorage(), warn: () => {}, autoFlush: false, requestIdle: null });
  for (const name of Object.keys(HELPERS)) assert.equal(typeof s[name], 'function', name);
  for (const name of MAC_ONLY_HELPERS) {
    assert.ok(!(name in HELPERS), name);
    assert.equal(typeof s[name], 'function', `${name} exists (so the refusal means something)`);
  }
  assert.ok(!('setClick' in HELPERS), 'setClick writes settings.click (device-local)');
  for (const [name, row] of Object.entries(HELPERS)) {
    if (row.ids) assert.ok(['addSong', 'duplicateSong', 'addSetlist'].includes(name), name);
  }
});

test('checkArgs: shapes, optional trailing args, unknown option keys, extra args', () => {
  const ok = (row, a) => checkArgs(row, a);
  assert.deepEqual(ok(HELPERS.addSong, [null, { name: 'X' }]), { ok: true, args: [undefined, { name: 'X' }] });
  assert.deepEqual(ok(HELPERS.addSong, []), { ok: true, args: [undefined, {}] });
  assert.equal(ok(HELPERS.addSong, [null, { name: 'X', evil: 1 }]).ok, false);
  assert.equal(ok(HELPERS.addSong, [null, {}, 3]).ok, false, 'extra argument');
  assert.equal(ok(HELPERS.addSong, ['song']).ok, false);
  assert.deepEqual(ok(HELPERS.moveSlot, ['song_a1', 0, 2]), { ok: true, args: ['song_a1', 0, 2] });
  assert.equal(ok(HELPERS.moveSlot, ['song_a1', 0]).ok, false, 'a required argument missing');
  assert.equal(ok(HELPERS.moveSlot, ['song_a1', 0.5, 2]).ok, false);
  assert.equal(ok(HELPERS.removeSlot, [null, 1]).ok, false, 'no current-song default');
  assert.equal(ok(HELPERS.deleteSong, ['__proto__']).ok, false);
  assert.equal(ok(HELPERS.deleteSong, ['a.b']).ok, false);
  assert.deepEqual(ok(HELPERS.setCurrentSetlist, [null]), { ok: true, args: [null] });
  assert.deepEqual(ok(HELPERS.setChart, ['song_a1', null]), { ok: true, args: ['song_a1', null] });
  assert.equal(ok(HELPERS.addSetlist, ['Sun', ['song_a', 3]]).ok, false);
  assert.deepEqual(ok(ACTIONS.selectSong, ['song_a1', { index: 2 }]), { ok: true, args: ['song_a1', { index: 2 }] });
  assert.equal(ok(ACTIONS.selectSong, ['song_a1', { when: 5 }]).ok, false, 'engine timing is never forwarded');
  assert.deepEqual(ok(ACTIONS.restartAudio, []), { ok: true, args: [] });
  assert.equal(ok(ACTIONS.restartAudio, [{ force: true }]).ok, false);
  assert.deepEqual(ok(ACTIONS['scenes.go'], [null]), { ok: true, args: [] });
  assert.equal(ok(ACTIONS.nextSong, 'x').ok, false);
  assert.equal(ok(undefined, []).ok, false);
});

test('page commands map to D34 bus commands with via remote', () => {
  for (const name of Object.keys(PAGE_COMMANDS)) {
    const c = busCommandOf(name);
    assert.equal(commandError(c), null, name);
    assert.equal(c.via, 'remote');
  }
  assert.deepEqual(busCommandOf('droneOn'), { v: 1, type: 'droneToggle', on: true, via: 'remote' });
  assert.equal(busCommandOf('master'), null);
  assert.equal(busCommandOf('toString'), null);
  assert.equal(busCommandOf('__proto__'), null);
});

test('tierError: control sends hello/cmd/get/trust/sub only; Lock refuses its cmd but panic; trusted passes', () => {
  assert.deepEqual([...TIERS], ['control', 'charts', 'trusted']); // D52
  for (const t of TIER_TYPES.control) {
    assert.equal(tierError('control', { t, cmd: 'nextSong', what: 'snapshot' }), null, t);
  }
  assert.equal(tierError('control', { t: 'op' }), 'not-trusted');
  assert.equal(tierError('control', { t: 'act' }), 'not-trusted');
  assert.equal(tierError('control', { t: 'nope' }), 'invalid');
  assert.equal(tierError('control', { t: 'cmd', cmd: 'nextSong' }, { locked: true }), 'locked');
  assert.equal(tierError('control', { t: 'cmd', cmd: 'panic' }, { locked: true }), null);
  assert.equal(tierError('control', { t: 'get', what: 'snapshot' }, { locked: true }), null,
    'reading is never locked (O2)');
  // busv2-review B1 / Q2: the Song bank is trusted-only
  assert.equal(tierError('control', { t: 'get', what: 'packs' }), 'not-trusted');
  assert.equal(tierError('control', { t: 'get', what: 'bankSong' }), 'not-trusted');
  assert.equal(tierError('trusted', { t: 'get', what: 'packs' }, { locked: true }), null);
  assert.equal(tierError('control', { t: 'get', what: 'library' }), 'invalid');
  assert.equal(tierError('trusted', { t: 'cmd', cmd: 'nextSong' }, { locked: true }), null);
  assert.equal(tierError('trusted', { t: 'op' }, { locked: true }), null);
  assert.equal(tierError('admin', { t: 'op' }), 'invalid');
  assert.equal(tierError('trusted', null), 'invalid');
  assert.equal(tierError('trusted', { t: 'allow' }), 'invalid', 'no message raises a tier');
});

test('cleanValue / setValueOf (busv2-review S4 / N4): depth counted from the root, reserved keys dropped', () => {
  const deep = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = [v];
    return v;
  };
  assert.deepEqual(cleanValue(5, 0), { ok: true, value: 5, depth: 0 });
  assert.equal(cleanValue(deep(3), 3).ok, true);
  assert.equal(cleanValue(deep(4), 3).ok, false);
  assert.equal(cleanValue(deep(100000), 32).ok, false, 'iterative: no stack overflow');
  const p = 'songs.a.b';
  assert.equal(setValueOf(p, deep(DEPTH_MAX - 3)).ok, true);
  assert.equal(setValueOf(p, deep(DEPTH_MAX - 2)).ok, false);
  assert.equal(setValueOf(Array.from({ length: DEPTH_MAX + 1 }, () => 's').join('.'), 1).ok, false);
  const v = JSON.parse('{"a":[{"__proto__":{"x":1},"b":2}],"constructor":1,"prototype":2}');
  const c = setValueOf(p, v);
  assert.equal(c.ok, true);
  assert.equal(JSON.stringify(c.value), '{"a":[{"b":2}]}');
  assert.equal(Object.getPrototypeOf(c.value.a[0]), Object.prototype);
  assert.equal(checkArgs(ACTIONS['scenes.adjust'], ['k', deep(40)]).ok, false);
  assert.deepEqual(checkArgs(ACTIONS.fadeOutAll, [-5]).args, [0.1]);
  assert.deepEqual(checkArgs(ACTIONS.fadeOutAll, []).args, []);
  assert.deepEqual([...GETS_BY_TIER.control], ['snapshot']);
});

test('round 2 N2-2: shapeReturn keeps fixed shapes and drops free text', () => {
  const path = '/Users/ryan/Music/x.wav';
  assert.equal(shapeReturn('none', { path }), null);
  assert.equal(shapeReturn('id', 'song_abc123'), 'song_abc123');
  assert.equal(shapeReturn('id', path), null);
  assert.equal(shapeReturn('bool', 1), true);
  assert.equal(shapeReturn('int', 2.5), null);
  assert.equal(shapeReturn(undefined, path), null, 'scalar: a string must be id-like');
  assert.equal(shapeReturn(undefined, { path }), null, 'scalar: no objects');
  assert.equal(shapeReturn(undefined, 'trial:3'), 'trial:3');
  assert.deepEqual(shapeReturn('record', { ok: true, path, filename: 'x.wav', note: `Saved to ${path}` }),
    { ok: true });
  assert.deepEqual(shapeReturn('record', { ok: false, cancelled: true }), { ok: false, cancelled: true });
  assert.deepEqual(shapeReturn('result', { ok: true, id: 'song_x1', existing: true, extra: path }),
    { ok: true, id: 'song_x1', existing: true });
  assert.deepEqual(shapeReturn('result', { ok: false, error: `${path}: unreadable` }), { ok: false, error: 'failed' });
  assert.deepEqual(shapeReturn('result', { ok: false, error: 'no-trial' }), { ok: false, error: 'no-trial' });
  for (const [name, row] of [...Object.entries(HELPERS), ...Object.entries(ACTIONS)]) {
    assert.ok(row.ret === undefined || ['none', 'bool', 'int', 'id', 'scalar', 'result', 'record', 'check'].includes(row.ret),
      name);
  }
  assert.equal(ACTIONS.record.ret, 'record');
});

test('round 2 N2-7: HEAVY_OPS is the native server\'s heavyOp table, and every name is a helper or action', () => {
  const src = readFileSync(new URL('../../../native/core/src/hostkit/remote_v2.cpp', import.meta.url), 'utf8');
  const m = /kHeavy\[\] = \{([^}]*)\}/.exec(src);
  assert.ok(m, 'kHeavy in remote_v2.cpp');
  const native = [...m[1].matchAll(/"([A-Za-z.]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(native, [...HEAVY_OPS].sort());
  for (const n of HEAVY_OPS) assert.ok(HELPERS[n] || ACTIONS[n], n);
  assert.ok(GETS_BY_TIER.trusted.includes('baseline') && !GETS_BY_TIER.control.includes('baseline'));
});

test('round 3 S3-1: tierError passes PANIC at every tier and Lock, both forms; other acts stay trusted', () => {
  for (const tier of TIERS) {
    for (const locked of [false, true]) {
      assert.equal(tierError(tier, { t: 'cmd', cmd: 'panic' }, { locked }), null);
      assert.equal(tierError(tier, { t: 'act', fn: 'panic' }, { locked }), null);
      assert.equal(tierError(tier, { t: 'act', fn: 'panic', args: [] }, { locked }), null);
      assert.equal(tierError(tier, { t: 'act', fn: 'panic', args: null }, { locked }), null);
    }
  }
  assert.equal(tierError('control', { t: 'act', fn: 'panic', args: [{}] }), 'not-trusted');
  assert.equal(tierError('control', { t: 'act', fn: 'panic', args: {} }), 'not-trusted');
  assert.equal(tierError('control', { t: 'act', fn: 'go' }, { locked: true }), 'not-trusted');
  assert.equal(tierError('control', { t: 'cmd', cmd: 'nextSong' }, { locked: true }), 'locked');
});

// ---- D52 (Ryan 2026-11-29): the charts level ("Charts & notes")
test('D52: tiers in rank order; the charts level writes charts and notes only, under Lock too (S5)', () => {
  assert.deepEqual(TIERS.map(tierRank), [0, 1, 2]);
  assert.equal(tierRank('admin'), -1);
  assert.ok(ERRORS.includes('wrong-pick') && ERRORS.includes('not-allowed'));
  assert.deepEqual([...CHARTS_HELPERS], ['setChart', 'chartHistory', 'notesHistory']); // D55: + the history steps
  assert.deepEqual([...CHARTS_FIELDS], ['chart', 'notes']);
  // the same cases as test_remote_v2.cpp "D52 gate" (remote_v2.cpp chartsOp)
  const ok = [
    { t: 'op', op: 'set', path: 'songs.song_a1.chart', value: null },
    { t: 'op', op: 'set', path: 'songs.factory:way-maker.notes', value: 'x' },
    { t: 'op', op: 'setChart', args: ['song_a1', { text: 'x' }] },
    { t: 'op', op: 'chartHistory', args: ['song_a1', 'undo', 'v1'] },
    { t: 'op', op: 'notesHistory', args: ['song_a1', 'restore', 'v2'] },
    // D56: a chart write the page confirmed for the song on the Mac's screen: the flag is remote-host's to read
    { t: 'op', op: 'setChart', args: ['song_a1', { text: 'x' }], live: true },
    { t: 'op', op: 'set', path: 'songs.song_a1.chart', value: null, live: true },
  ];
  const no = [
    { t: 'op', op: 'set', path: 'songs.song_a1.name', value: 'x' },
    { t: 'op', op: 'set', path: 'songs.song_a1.chart.text', value: 'x' },
    { t: 'op', op: 'set', path: 'songs.__proto__.chart', value: 1 },
    { t: 'op', op: 'set', path: 'settings.monoOutput', value: true },
    { t: 'op', op: 'set', path: 'songs..chart', value: 1 },
    { t: 'op', op: 'set' },
    { t: 'op', op: 'addSong', args: [] },
  ];
  for (const m of ok) {
    assert.ok(chartsOp(m), JSON.stringify(m));
    assert.equal(tierError('charts', m), null, JSON.stringify(m));
    assert.equal(tierError('charts', m, { locked: true }), null, JSON.stringify(m)); // S5: under Lock too
    assert.equal(tierError('control', m), 'not-trusted');
    assert.equal(tierError('trusted', m, { locked: true }), null);
  }
  for (const m of no) {
    assert.ok(!chartsOp(m), JSON.stringify(m));
    assert.equal(tierError('charts', m), 'not-trusted', JSON.stringify(m));
    assert.equal(tierError('charts', m, { locked: true }), 'not-trusted', JSON.stringify(m));
  }
  assert.equal(tierError('charts', { t: 'act', fn: 'go' }), 'not-trusted');
  // D56: D52's chooser act is gone (trusted passes the gate as any act, and remote-host has no such action)
  assert.equal(tierError('charts', { t: 'act', fn: 'applyPendingChart', args: ['s'] }), 'not-trusted');
  assert.ok(!('applyPendingChart' in ACTIONS));
  assert.equal(tierError('charts', { t: 'act', fn: 'panic' }, { locked: true }), null);
  assert.equal(tierError('charts', { t: 'cmd', cmd: 'nextSong' }), null);
  assert.equal(tierError('charts', { t: 'cmd', cmd: 'nextSong' }, { locked: true }), 'locked');
  assert.equal(tierError('charts', { t: 'cmd', cmd: 'panic' }, { locked: true }), null);
  // D56: D52's peek of a held chart is gone: an unknown get at every tier (remote_v2.cpp: the same)
  for (const tier of TIERS) assert.equal(tierError(tier, { t: 'get', what: 'pendingChart', arg: 's' }), 'invalid');
  assert.equal(tierError('charts', { t: 'get', what: 'packs' }), 'not-trusted');
  assert.equal(tierError('charts', { t: 'get', what: 'baseline' }), 'not-trusted');
  // allow / deny / newCode are the native server's: never a remote-host message at any tier
  for (const t of ['allow', 'deny', 'newCode']) {
    for (const tier of TIERS) assert.equal(tierError(tier, { t }), 'invalid');
  }
  // every charts-level path is one the store writes whole (setPathError passes it)
  assert.equal(setPathError('songs.song_a1.chart'), null);
  assert.equal(setPathError('songs.song_a1.notes'), null);
  // the C++ gate has the same case table
  const src = readFileSync(new URL('../../../native/core/tests/hostkit/test_remote_v2.cpp', import.meta.url), 'utf8');
  for (const m of [...ok, ...no]) {
    if (m.path) assert.ok(src.includes(`"path":"${m.path}"`), `ctest has ${m.path}`);
  }
});
