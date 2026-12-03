// Lane PL2: app/js/shared/plugin-ops.js (the plugin `rig.act` allowlist and its remote-host messages) and
// app/js/plugin-actions.js over a real store and the real controller (remote-host.js at the trusted tier).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIONS, PAGE_COMMANDS, HELPERS, MAC_ONLY_HELPERS, MAC_ONLY_SHELL,
} from '../../../app/js/shared/remote-ops.js';
import {
  PLUGIN_GRANTABLE, PLUGIN_EXCLUDED, pluginDevice, pluginGate, pluginMessage,
} from '../../../app/js/shared/plugin-ops.js';
import { createPluginActions, cleanPluginName, cleanPluginText } from '../../../app/js/plugin-actions.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc } from '../../phase1/shell/helpers.mjs';

const all = new Set([...Object.keys(ACTIONS), ...Object.keys(PAGE_COMMANDS)]);

test('the allowlist is ACTIONS ∪ PAGE_COMMANDS minus the excluded edits (PL1 review N9)', () => {
  for (const n of PLUGIN_GRANTABLE) assert.ok(all.has(n), `${n} is a remote-ops name`);
  for (const n of Object.keys(PLUGIN_EXCLUDED)) assert.ok(Object.hasOwn(ACTIONS, n), `${n} is an ACTION`);
  const want = [...all].filter((n) => !Object.hasOwn(PLUGIN_EXCLUDED, n)).sort();
  assert.deepEqual([...PLUGIN_GRANTABLE].sort(), want);
});

for (const name of Object.keys(PLUGIN_EXCLUDED)) {
  test(`N9: ${name} is never reachable, even when a manifest lists it`, () => {
    assert.equal(pluginGate(name, [name]), 'no-permission');
    assert.equal(pluginMessage(name, [], 'p1'), null);
  });
}

test('Mac-only (R9) and helper names are never reachable', () => {
  const names = [...Object.keys(HELPERS), ...MAC_ONLY_HELPERS, ...MAC_ONLY_SHELL, 'set', 'op', 'importJSON',
    '__proto__', 'constructor', 'toString', 'hasOwnProperty'];
  for (const n of names) {
    assert.equal(pluginGate(n, [n]), 'no-permission', n);
    assert.equal(pluginMessage(n, [], 'p1'), null, n);
  }
});

test('the gate: granted and grantable, or no-permission', () => {
  assert.equal(pluginGate('go', ['go']), null);
  assert.equal(pluginGate('go', ['cueSong']), 'no-permission');
  assert.equal(pluginGate('go', null), 'invalid');
  assert.equal(pluginGate(7, ['go']), 'invalid');
});

test('messages: ACTIONS as act, the other page commands as cmd; only name and args', () => {
  assert.deepEqual(pluginMessage('transposeBy', [2], 'p1'), { t: 'act', id: 'p1', fn: 'transposeBy', args: [2] });
  assert.deepEqual(pluginMessage('panic', [], 'p2'), { t: 'act', id: 'p2', fn: 'panic' });
  assert.deepEqual(pluginMessage('droneOn', [1], 'p3'), { t: 'cmd', id: 'p3', cmd: 'droneOn' });
  assert.deepEqual(pluginMessage('nextSnapshot', undefined, 'p4'), { t: 'cmd', id: 'p4', cmd: 'nextSnapshot' });
  assert.deepEqual(pluginMessage('go', { by: 'mac' }, 'p5'), { t: 'act', id: 'p5', fn: 'go' }, 'args not an array');
});

test('the device is stamped from a valid plugin id only (S3, N3)', () => {
  assert.equal(pluginDevice('com.example.x'), 'plugin:com.example.x');
  for (const bad of ['com.example.x\n', 'x', 'COM.x.y', 'a.b/../c', '', null, 7, `a.${'b'.repeat(70)}`]) {
    assert.equal(pluginDevice(bad), null, JSON.stringify(bad));
  }
});

test('cleanPluginName: no control or bidi characters, capped (N8)', () => {
  assert.equal(cleanPluginName('\u202eRig\nOfficial\u200b'), 'Rig Official');
  assert.equal(cleanPluginName('x'.repeat(100)).length, 64);
  assert.equal(cleanPluginName(''), 'a plugin');
});

test('cleanPluginText: R2-N2 invisible, interlinear, tag characters, lone surrogates and long mark runs go', () => {
  for (const ch of ['\ufeff', '\u200b', '\u2060', '\u2064', '\ufff9', '\ufffb', '\u{e0001}', '\u{e007f}', '\ud800',
    '\udfff']) {
    assert.equal(cleanPluginText(`a${ch}b`, 80), 'ab', JSON.stringify(ch));
  }
  assert.equal(cleanPluginText(`e${'\u0301'.repeat(9)}x`, 80), `e${'\u0301'.repeat(4)}x`);
  assert.equal(cleanPluginText('\u{1F469}\u200d\u{1F4BB} Keys', 80), '\u{1F469}\u200d\u{1F4BB} Keys', 'ZWJ stays');
  assert.equal(cleanPluginText('a\u2028b\tc', 80), 'a b c');
  assert.equal(cleanPluginText('x'.repeat(100), 80).length, 80);
});

async function rig() {
  const store = makeStore();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const controller = createController({ store, engine: fakeEngine(), midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
  await controller.start();
  const toasts = [];
  const pending = [];
  const timers = {
    setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length),
    clearTimeout: (i) => { if (pending[i - 1]) pending[i - 1].fn = null; },
  };
  const pa = createPluginActions({ store, controller, toast: (t) => toasts.push(t), timers, idleMs: 1000 });
  return { store, controller, pa, toasts, pending };
}

const FROM = { plugin: 'org.example.follow', name: 'Follower', session: 1, granted: ['transposeBy', 'go', 'droneOn'] };

test('plugin-actions: a granted action runs through remote-host on the real controller', async () => {
  const { store, pa, toasts } = await rig();
  const song = () => store.currentSong();
  const before = song().hearIn;
  const a = await pa.act(FROM, { id: 'p1', name: 'transposeBy', args: [2] });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.notEqual(song().hearIn, before, 'Hear-In moved');
  assert.ok(toasts.some((t) => t === 'Changed by Follower'), `toast: ${toasts}`);
  assert.equal(pa.live, true);
});

test('plugin-actions: refusals (not granted, excluded, Mac-only, bad stamp)', async () => {
  const { pa } = await rig();
  assert.deepEqual(await pa.act(FROM, { id: 'p1', name: 'selectSong', args: ['x'] }),
    { ok: false, error: 'no-permission' });
  const greedy = { ...FROM, granted: ['addFromBank', 'importJSON', 'record'] };
  for (const name of greedy.granted) {
    assert.deepEqual(await pa.act(greedy, { id: 'p2', name }), { ok: false, error: 'no-permission' }, name);
  }
  assert.deepEqual(await pa.act({ ...FROM, plugin: 'Mac' }, { id: 'p3', name: 'go' }), { ok: false, error: 'invalid' });
  assert.deepEqual(await pa.act(FROM, { id: 3, name: 'go' }), { ok: false, error: 'invalid' });
  assert.equal(pa.live, false, 'nothing made for a refusal');
});

test('plugin-actions: remote-host checks the arguments (trusted-tier shapes)', async () => {
  const { pa } = await rig();
  const a = await pa.act(FROM, { id: 'p1', name: 'transposeBy', args: ['up'] });
  assert.equal(a.ok, false);
  assert.equal(a.error, 'invalid');
});

test('plugin-actions: the remote-host instance goes after the idle time and comes back on the next act', async () => {
  const { pa, pending } = await rig();
  await pa.act(FROM, { id: 'p1', name: 'go' });
  assert.equal(pa.live, true);
  const last = pending.filter((p) => p.fn && p.ms === 1000).pop();
  last.fn();
  assert.equal(pa.live, false);
  const b = await pa.act(FROM, { id: 'p2', name: 'droneOn' });
  assert.equal(b.ok, true, JSON.stringify(b));
  pa.dispose();
  assert.equal(pa.live, false);
});
