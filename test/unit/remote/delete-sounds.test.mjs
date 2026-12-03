// Lane DELSOUNDS (R9: Mac only): no remote device, at any tier, can list or delete the Mac's sound files. The Mac's
// executor (remote-host.js) never reaches window.rig; the names are refused 'mac-only' as ops and actions, and every
// other message form is refused too. Spies on window.rig, the store and the controller prove nothing ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import {
  TIERS, MAC_ONLY_SHELL, HELPERS, ACTIONS, PAGE_COMMANDS, GETS_BY_TIER,
} from '../../../app/js/shared/remote-ops.js';

const NAMES = ['trashUserSamples', 'deletableSamples', 'deleteUserSamples'];

function setup() {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const ran = [];
  const spy = (where, name) => (...a) => {
    ran.push(`${where}.${name}`);
    return { ok: true, trashed: a };
  };
  for (const n of NAMES) store[n] = spy('store', n);
  const controller = new EventTarget();
  controller.handleRemoteCommand = () => true;
  controller.songState = (id) => ({ id, playing: false });
  controller.scenes = { state: () => ({ id: null, n: null, count: 0 }) };
  controller.goTarget = () => null;
  controller.trial = () => null;
  controller.engineSlots = () => 4;
  controller.onStatus = () => () => {};
  for (const n of NAMES) controller[n] = spy('controller', n);
  const prevRig = globalThis.rig;
  globalThis.rig = Object.fromEntries(NAMES.map((n) => [n, spy('rig', n)]));
  let t = 1000;
  const host = createRemoteHost({
    store, controller, engine: null, now: () => t, timers: { setTimeout: () => 0, clearTimeout: () => {} },
    publish: () => {}, reply: () => {}, onEdited: () => {}, macVersion: '2.0.0-test',
    tierOf: (device) => device.slice(2), // 'd-<tier>'
    monoNow: () => t,
  });
  const restore = () => {
    globalThis.rig = prevRig;
    t += 1;
  };
  return { host, ran, restore };
}

test('MAC_ONLY_SHELL names the delete members; no remote table lets them through', () => {
  assert.deepEqual([...MAC_ONLY_SHELL], ['deletableSamples', 'trashUserSamples']);
  for (const n of NAMES) {
    assert.ok(!(n in HELPERS), `helper ${n}`);
    assert.ok(!(n in ACTIONS), `action ${n}`);
    assert.ok(!(n in PAGE_COMMANDS), `command ${n}`);
    for (const tier of TIERS) assert.ok(!GETS_BY_TIER[tier].includes(n), `${tier} get ${n}`);
  }
});

test('every tier: op / act / cmd / get / set forms of the delete are refused and nothing runs', async () => {
  const { host, ran, restore } = setup();
  try {
    let n = 0;
    for (const tier of TIERS) {
      const from = { device: `d-${tier}`, tier, name: tier, session: 1 };
      for (const name of NAMES) {
        const msgs = [
          { t: 'op', op: name, args: [['user:sk-church-grand']] },
          { t: 'op', op: name, args: [] },
          { t: 'act', fn: name, args: [['user:sk-church-grand']] },
          { t: 'act', fn: name, args: [] },
          { t: 'cmd', cmd: name },
          { t: 'get', what: name },
          { t: 'op', op: 'set', path: `settings.${name}`, value: ['user:sk-church-grand'] },
        ];
        for (const m of msgs) {
          const a = await host.receive(from, { ...m, id: `x${n++}` });
          assert.equal(a.ok, false, `${tier} ${JSON.stringify(m)}`);
          if (tier === 'trusted' && MAC_ONLY_SHELL.includes(name) && (m.t === 'op' || m.t === 'act')
            && m.op !== 'set') {
            assert.equal(a.error, 'mac-only', `${tier} ${JSON.stringify(m)}`);
          }
        }
      }
    }
    assert.deepEqual(ran, [], 'no rig, store or controller member was called');
  } finally {
    restore();
  }
});

test('remote-host never touches window.rig (so no remote message can reach the Mac’s Trash)', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../../../app/js/remote-host.js', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /globalThis\.rig|window\.rig|\brig\.[a-zA-Z]+\(/);
  assert.doesNotMatch(src, /trashUserSamples\(|deletableSamples\(/);
});
