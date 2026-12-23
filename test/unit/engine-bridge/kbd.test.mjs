// KBD (D42) on the bridge: `play {from}` on note-on / note-off / pedal, `song {inputs}` (engine.setLayerInputs),
// the `noteSources` flag from hello's 'noteSource' capability, and the mock's per-source netting. The core side is
// native/core/tests/test_kbd.cpp (unit.kbd).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, flush, rig } from './helpers.mjs';

const flat = (list) => list.flatMap((b) => (Array.isArray(b) ? b : [b]));
const sent = (log, op) => flat(log.toNative).filter((m) => m.op === op).map(({ v, id, op: o, ...m }) => m);
const FP = { port: 'in-1', keyboard: 'FP-10', channel: 1 };
const KS = { port: 'in-2', keyboard: 'Keystation 49', channel: 3 };

test('contract: play takes from, song takes inputs (minor 6), setLayerInputs / noteSources are native-only', () => {
  const play = api.messages.ops.find((o) => o.op === 'play');
  const song = api.messages.ops.find((o) => o.op === 'song');
  assert.equal(play.args.from, '{port, keyboard?, channel?, slot?}?'); // slot: PLAYNOTES (D67, minor 8)
  assert.equal(song.args.inputs, '[{keyboard?, channel?}|null]?');
  assert.ok(song.maps.includes('setLayerInputs'));
  assert.ok(song.order.includes('inputs'));
  const by = new Map(api.methods.map((m) => [m.name, m]));
  for (const n of ['setLayerInputs', 'noteSources']) assert.equal(by.get(n).nativeOnly, true, n);
  assert.deepEqual(by.get('setLayerInputs').bridge, { op: 'song', field: 'inputs' });
});

test('noteSources follows hello; without it setLayerInputs sends nothing', async () => {
  const r = rig();
  assert.equal(r.engine.noteSources, false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.noteSources, true, 'the mock advertises noteSource');
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'noteSource') };
  assert.equal(r.engine.noteSources, false, 'an older core');
  assert.equal(r.engine.setLayerInputs([{ keyboard: 'FP-10' }]), false);
  await flush();
  assert.deepEqual(sent(r.log, 'song').filter((m) => 'inputs' in m), []);
  r.mock.close();
});

test('PLAYNOTES (D67): noteSlots follows hello capability noteSlot; from.slot goes only to such a core', async () => {
  const r = rig();
  assert.equal(r.engine.noteSlots, false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.noteSlots, true, 'the mock advertises noteSlot');
  const P = { port: '@plugin:local.x#2', keyboard: '', slot: 2 };
  r.engine.noteOn(60, 50, { from: P });
  r.engine.noteOff(60, { from: P });
  r.engine.noteOn(61, 50, { from: { ...P, slot: 16 } }); // not a place: left out
  await flush();
  const plays = sent(r.log, 'play').filter((m) => m.from && m.from.port.startsWith('@plugin:'));
  assert.deepEqual(plays.map((m) => m.from), [{ port: P.port, slot: 2 }, { port: P.port, slot: 2 }, { port: P.port }]);
  const by = new Map(api.methods.map((m) => [m.name, m]));
  assert.equal(by.get('noteSlots').nativeOnly, true);
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'noteSlot') };
  assert.equal(r.engine.noteSlots, false, 'an older core');
  r.engine.noteOn(62, 50, { from: P });
  await flush();
  assert.deepEqual(sent(r.log, 'play').filter((m) => m.n === 62).map((m) => m.from), [{ port: P.port }]);
  r.mock.close();
});

test('ATTACK (D72): a note\'s own fade goes only to a core with noteFade, clamped to 0..8 s', async () => {
  const r = rig();
  assert.equal(r.engine.noteFades, false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.noteFades, true, 'the mock advertises noteFade');
  r.engine.noteOn(60, 50, { fade: 3 });
  r.engine.noteOn(61, 50, { fade: 0 });
  r.engine.noteOn(62, 50, { fade: 99 });
  r.engine.noteOn(63, 50, {});
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'noteFade') };
  r.engine.noteOn(64, 50, { fade: 3 });
  await flush();
  const plays = sent(r.log, 'play').filter((m) => m.e === 'on' && m.n >= 60 && m.n <= 64);
  assert.deepEqual(plays.map((m) => m.fade), [3, 0, 8, undefined, undefined]);
  assert.equal('fade' in plays[3], false);
  r.mock.close();
});

test('ALIVE (D99): the pedal\'s place goes only to a core with pedalDepth, and moves no sustain', async () => {
  const r = rig();
  assert.equal(r.engine.pedalDepth(0.4), false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.pedalDepth(0.4), true);
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'pedalDepth') };
  assert.equal(r.engine.pedalDepth(0.5), false, 'an older core');
  await flush();
  const got = sent(r.log, 'play').filter((m) => m.e === 'pedal').map(({ v: _v, op: _o, id: _i, ...m }) => m);
  assert.deepEqual(got, [{ e: 'pedal', value: 0.4 }]);
  r.mock.close();
});

test('ATTACK (D73): pluginLevel goes only to a core with noteLevel; null = the session is over', async () => {
  const r = rig();
  assert.equal(r.engine.pluginLevel({ level: 1, secs: 1 }), false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.noteLevels, true);
  assert.equal(r.engine.pluginLevel({ level: 0.3, secs: 12, slot: 2, cut: 1500 }), true);
  assert.equal(r.engine.pluginLevel({ level: 0, secs: 1, slot: undefined, cut: undefined }), true);
  assert.equal(r.engine.pluginLevel(null), true);
  await flush();
  const got = sent(r.log, 'play').filter((m) => m.e === 'level').map(({ v: _v, op: _o, id: _i, ...m }) => m);
  assert.deepEqual(got, [{ e: 'level', level: 0.3, seconds: 12, slot: 2, cut: 1500 }, { e: 'level', level: 0, seconds: 1 },
    { e: 'level' }]);
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'noteLevel') };
  assert.equal(r.engine.pluginLevel(null), false, 'an older core');
  r.mock.close();
});

test('SURROUND (D75): mode, spots, a note\'s spot and a sound\'s place go only to a core with surround', async () => {
  const r = rig();
  const pos = { az: -62, el: 5, dist: 6, width: 18 };
  assert.equal(r.engine.setSurround('headphones'), false, 'before hello answers');
  await r.engine.start();
  assert.equal(r.engine.surroundAvailable, true, 'the mock advertises surround');
  assert.equal(r.engine.setSurround('headphones'), true);
  assert.equal(r.engine.pluginSpot(3, pos, 20), true);
  r.engine.noteOn(60, 50, { spot: 3 });
  r.engine.noteOn(61, 50, {});
  r.engine.pluginSound('play', { ref: 'a/b', pos: 'around' }).catch(() => {});
  r.engine._info = { ...r.engine._info, caps: r.engine._info.caps.filter((c) => c !== 'surround') };
  assert.equal(r.engine.setSurround('off'), false, 'an older core, or the iPad\'s');
  assert.equal(r.engine.pluginSpot(3, pos), false);
  r.engine.noteOn(62, 50, { spot: 3 });
  r.engine.pluginSound('play', { ref: 'a/c', pos }).catch(() => {});
  await flush();
  assert.deepEqual(sent(r.log, 'config').map((m) => m.surround).filter(Boolean), ['headphones']);
  const plays = sent(r.log, 'play');
  assert.deepEqual(plays.filter((m) => m.e === 'spot').map((m) => [m.spot, m.pos, m.seconds]), [[3, pos, 20]]);
  assert.deepEqual(plays.filter((m) => m.e === 'on').map((m) => [m.n, m.spot]), [[60, 3], [61, undefined], [62, undefined]]);
  assert.deepEqual(sent(r.log, 'sound').map((m) => [m.ref, m.pos]), [['a/b', 'around'], ['a/c', undefined]]);
  r.mock.close();
});

test('noteOn / noteOff / sustain carry from (cleaned); without it the message is as before', async () => {
  const r = rig();
  await r.engine.start();
  r.engine.noteOn(60, 90, { from: FP });
  r.engine.noteOn(62, 80, { from: { port: 'in-2', keyboard: '', channel: 0 } }); // empty name / channel 0 dropped
  r.engine.noteOn(64, 0, { from: KS }); // velocity 0 = note-off, with its source
  r.engine.noteOff(60, { from: FP });
  r.engine.noteOn(65, 70);
  r.engine.noteOn(66, 70, { from: { keyboard: 'no port' } }); // no port: source-less
  r.engine.sustain(true, { from: FP });
  r.engine.sustain(true);
  await flush();
  assert.deepEqual(sent(r.log, 'play'), [
    { e: 'on', n: 60, vel: 90, from: FP },
    { e: 'on', n: 62, vel: 80, from: { port: 'in-2' } },
    { e: 'off', n: 64, from: KS },
    { e: 'off', n: 60, from: FP },
    { e: 'on', n: 65, vel: 70 },
    { e: 'on', n: 66, vel: 70 },
    { e: 'pedal', down: true, from: FP },
    { e: 'pedal', down: true },
  ]);
  assert.deepEqual(r.mock.findings, []);
  r.mock.close();
});

test('setLayerInputs: 16 entries, null = Any, junk dropped; the mock keeps them', async () => {
  const r = rig();
  await r.engine.start();
  assert.equal(r.engine.setLayerInputs([{ keyboard: 'FP-10' }, null, { channel: 2 }, { keyboard: '', channel: 17 },
    { keyboard: 'Keystation 49', channel: 16 }]), true);
  await flush();
  const m = sent(r.log, 'song').find((x) => 'inputs' in x);
  assert.equal(m.inputs.length, 16);
  assert.deepEqual(m.inputs.slice(0, 6), [{ keyboard: 'FP-10' }, null, { channel: 2 }, null,
    { keyboard: 'Keystation 49', channel: 16 }, null]);
  assert.deepEqual(r.mock.inputs.slice(0, 3), [{ keyboard: 'FP-10' }, null, { channel: 2 }]);
  assert.deepEqual(r.mock.findings, []);
  r.mock.close();
});

test('the pedal readout is the OR of the inputs\' pedals; panic lifts them all', async () => {
  const r = rig();
  await r.engine.start();
  r.engine.sustain(true, { from: FP });
  r.engine.sustain(true, { from: KS });
  r.engine.sustain(false, { from: FP });
  assert.equal(r.engine.pedal, true, 'the Keystation still holds');
  r.engine.sustain(false, { from: KS });
  assert.equal(r.engine.pedal, false);
  r.engine.sustain(true, { from: KS });
  r.engine.allNotesOff();
  assert.equal(r.engine.pedal, false);
  r.engine.sustain(true, { from: FP });
  assert.equal(r.engine.pedal, true, 'a fresh press after the panic counts alone');
  await flush();
  assert.equal(r.mock.pedal, true);
  r.mock.close();
});

test('mock: the same note from two sources is held until both let go; a duplicate source is ignored', async () => {
  const r = rig();
  await r.engine.start();
  r.engine.noteOn(60, 90, { from: FP });
  r.engine.noteOn(60, 90, { from: KS });
  r.engine.noteOn(60, 90, { from: KS });
  r.engine.noteOff(60, { from: FP });
  await flush();
  assert.deepEqual([...r.mock.held.keys()], [60]);
  r.engine.noteOff(60, { from: KS });
  await flush();
  assert.deepEqual([...r.mock.held.keys()], []);
  r.mock.close();
});
