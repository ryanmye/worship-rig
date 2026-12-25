// OUT (D42) on the bridge: `song {outputs}` (engine.setOutputs), click `output` pair numbers, the `outputsAvailable`
// flag from hello's 'outputs' capability, outputPairs() from the state's channels, and the mock's answers. The core
// side is native/core/tests/test_outputs.cpp (unit.outputs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, flush, rig } from './helpers.mjs';

const flat = (list) => list.flatMap((b) => (Array.isArray(b) ? b : [b]));
const sent = (log, op) => flat(log.toNative).filter((m) => m.op === op).map(({ v, id, op: o, ...m }) => m);

test('contract: song takes outputs (minor 7), setOutputs / outputPairs are native-only, click output pairs', () => {
  const song = api.messages.ops.find((o) => o.op === 'song');
  const click = api.messages.ops.find((o) => o.op === 'click');
  assert.equal(song.args.outputs, '{slots?, drone?}?');
  assert.ok(song.maps.includes('setOutputs'));
  assert.ok(song.order.includes('outputs'));
  assert.equal(click.args.output, "'main'|'aux'|2|3|4|5|6|7|8?");
  const by = new Map(api.methods.map((m) => [m.name, m]));
  for (const n of ['setOutputs', 'outputPairs']) assert.equal(by.get(n).nativeOnly, true, n);
  assert.deepEqual(by.get('setOutputs').bridge, { op: 'song', field: 'outputs' });
  assert.equal(api.contractVersion, '1.15.0'); // 1.15 = LEVELS (D112); 1.14 = D108; 1.13 = SEQ (D106); 1.12 = SOUNDFX (D105); 1.11 = MIDIOUT (D103); 1.10 = OUTCOMP (D101); 1.9 = AFTERGLOW (D97); 1.8 = ALIVE (D99); 1.7 = AUHOST (D90); 1.6 = STEMS (D78), SHIMMER (D77), ARP (D76); 1.5 = SURROUND (D75); OUT; 1.2 = PLAYNOTES (D67); 1.3 = SOUNDS (D71); 1.4 = ATTACK (D72)
});

test('outputsAvailable follows hello; without it setOutputs sends nothing', async () => {
  const r = rig();
  assert.equal(r.engine.outputsAvailable, false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.outputsAvailable, true, 'the mock advertises outputs');
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'outputs') };
  assert.equal(r.engine.outputsAvailable, false, 'an older core');
  assert.equal(r.engine.setOutputs({ slots: [2] }), false);
  assert.equal(r.engine.outputPairs().available, false);
  await flush();
  assert.deepEqual(sent(r.log, 'song').filter((m) => 'outputs' in m), []);
  r.mock.close();
});

test('setOutputs: song pair numbers 2..8 kept, Main / bad values sent as null, drone only when given', async () => {
  const r = rig();
  await r.engine.start();
  assert.equal(r.engine.setOutputs({ slots: [null, 2, 1, 9, 2.5, '3', 8] }), true);
  assert.equal(r.engine.setOutputs({ drone: 3 }, { when: 1.5 }), true);
  assert.equal(r.engine.setOutputs({ drone: null }), true);
  await flush();
  assert.deepEqual(sent(r.log, 'song').filter((m) => 'outputs' in m), [
    { outputs: { slots: [null, 2, null, null, null, null, 8] } },
    { outputs: { drone: 3 }, when: 1.5 },
    { outputs: { drone: null } },
  ]);
  assert.deepEqual(r.mock.outputs, { slots: [null, 2, null, null, null, null, 8], drone: null });
  assert.deepEqual(r.mock.findings, []);
  r.mock.close();
});

test('outputPairs: pairs = floor(channels / 2) of the device the core opened', async () => {
  const r = rig({ channels: 8 });
  await r.engine.start();
  await flush();
  const o = r.engine.outputPairs();
  assert.equal(o.available, true);
  assert.equal(o.channels, 8);
  assert.equal(o.pairs, 4);
  assert.equal(typeof o.deviceId, 'string');
  r.mock.close();
});

test('setClick: a pair number goes out as a number (3..8), 2 as "aux"; the reply says if the device has it',
  async () => {
  const r = rig({ channels: 6 });
  await r.engine.start();
  await flush();
  assert.deepEqual(r.engine.setClick({ output: 3 }), { output: 'aux', auxAvailable: true, pair: 3 });
  assert.deepEqual(r.engine.setClick({ output: 4 }), { output: 'main', auxAvailable: false, pair: 4 });
  assert.deepEqual(r.engine.setClick({ output: 'aux' }), { output: 'aux', auxAvailable: true });
  assert.deepEqual(r.engine.setClick({ output: 2 }), { output: 'aux', auxAvailable: true });
  assert.deepEqual(r.engine.setClick({ output: 'main' }), { output: 'main', auxAvailable: true });
  await flush();
  assert.deepEqual(sent(r.log, 'click').map((m) => m.output), [3, 'main', 'aux', 'aux', 'main']);
  assert.deepEqual(r.mock.findings, []);
  r.mock.close();
});
