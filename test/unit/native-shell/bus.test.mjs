// Remote lane (D45): app/js/native-shell/40-bus.js, the Mac command bus and rig.remote, over a fake rigShell handler.
// Then shared/bus.js running on top of it, as the controller uses it in the native app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadShell, plain } from './fake-shell.mjs';
import { createBus } from '../../../app/js/shared/bus.js';

const state = {
  v: 1, current: null, modes: [], master: 1, masterDb: 0, droneOn: false, droneKey: '', audio: 'running',
  latencyMs: 0, midi: { connected: false, name: null }, lowResource: false, recording: false, windowVisible: true,
  memoryMB: null, locked: false,
};

test('busPublish sends the JSON text (objects stringified); onBusCommand gets what Swift relays', async () => {
  const { win, handler } = loadShell({ handlers: { busPublish: () => ({ ok: true }) } });
  const rig = win.rig;
  assert.equal(typeof rig.busPublish, 'function');
  assert.deepEqual(plain(await rig.busPublish('{"v":1}')), { ok: true });
  await rig.busPublish({ v: 1 });
  assert.deepEqual(handler.calls.map((c) => c.json), ['{"v":1}', '{"v":1}']);
  const got = [];
  const off = rig.onBusCommand((j) => got.push(j));
  const off2 = rig.onBusCommand(() => { throw new Error('x'); });
  win.__rigShell.bus('{"v":1,"type":"panic","via":"remote"}');
  win.__rigShell.bus({ not: 'a string' }); // ignored
  off();
  off2();
  win.__rigShell.bus('{"v":1,"type":"nextSong"}');
  assert.deepEqual(got, ['{"v":1,"type":"panic","via":"remote"}']);
  assert.equal(rig.onBusCommand('nope')(), undefined);
});

test('rig.remote on macOS: calls, and onInfo gets the parsed info Swift pushes; none on the iPad', async () => {
  const { win, handler } = loadShell({
    handlers: { remoteInfo: () => ({ on: false }), remoteSetEnabled: (b) => ({ on: b.on }), remoteNewCode: () => ({}),
      remoteForgetAll: () => ({}) },
  });
  const r = win.rig.remote;
  assert.deepEqual(plain(await r.info()), { on: false });
  assert.deepEqual(plain(await r.setEnabled(true)), { on: true });
  assert.deepEqual(plain(await r.setEnabled('yes')), { on: false }, 'only true switches it on');
  await r.newCode();
  await r.forgetAll();
  assert.deepEqual(handler.calls.map((c) => c.m), ['remoteInfo', 'remoteSetEnabled', 'remoteSetEnabled', 'remoteNewCode',
    'remoteForgetAll']);
  const infos = [];
  const off = r.onInfo((i) => infos.push(plain(i)));
  win.__rigShell.remoteInfo('{"on":true,"port":8450}');
  win.__rigShell.remoteInfo('not json');
  off();
  win.__rigShell.remoteInfo('{"on":false}');
  assert.deepEqual(infos, [{ on: true, port: 8450 }]);
  const ipad = loadShell({ config: { platform: 'ipados' } });
  assert.equal(typeof ipad.win.rig.busPublish, 'function', 'the bus is on both');
  assert.equal(ipad.win.rig.remote, undefined, 'the remote is the Mac app\'s (D34)');
});

test('injected twice: one set of members, commands delivered once', () => {
  const { win, run } = loadShell();
  const first = win.rig.busPublish;
  run();
  assert.equal(win.rig.busPublish, first);
  const got = [];
  win.rig.onBusCommand((j) => got.push(j));
  win.__rigShell.bus('{"v":1,"type":"panic"}');
  assert.equal(got.length, 1);
});

test('shared/bus.js over the shell: publish → busPublish, relayed commands → onCommand (checked again)', async () => {
  const { win, handler } = loadShell({ handlers: { busPublish: () => ({ ok: true }) } });
  const warns = [];
  const bus = createBus({ role: 'main', rig: win.rig, BroadcastChannel: null, now: () => 0,
    timers: { setTimeout: () => 0, clearTimeout: () => {} }, warn: (m) => warns.push(m) });
  assert.deepEqual(bus.transport, { publish: 'rig', commands: 'rig', subscribe: 'none', command: 'none' });
  assert.equal(bus.publish(state), true);
  assert.deepEqual(JSON.parse(handler.calls[0].json), state);
  const cmds = [];
  bus.onCommand((c) => cmds.push(c));
  win.__rigShell.bus('{"v":1,"type":"droneToggle","on":true,"via":"remote"}');
  win.__rigShell.bus('{"v":1,"type":"panic","via":"elsewhere"}');
  assert.deepEqual(cmds, [{ v: 1, type: 'droneToggle', on: true, via: 'remote' }]);
  assert.deepEqual(warns, ['dropped an invalid command (via)']);
});

// ---- Full remote (D49, REMOTE-FULL step 8): rig.remote's v2 members over RigBus (off by default)

test('full remote: Settings actions pass device / check, and every info reply refreshes the tier map', async () => {
  const devices = [{ id: 'd1', name: 'iPhone', tier: 'control', address: '192.168.1.20', check: 47, pendingSec: 90 },
    { id: 'd2', name: 'iPad', tier: 'trusted', address: '192.168.1.21', check: null, pendingSec: 0 }];
  const info = (extra = {}) => ({ on: true, v2: true, fullRemote: true, screenLocked: false, devices, ...extra });
  const { win, handler } = loadShell({ handlers: {
    remoteInfo: () => info(), remoteSetFull: (b) => info({ fullRemote: b.on }),
    remoteAllow: (b) => info({ ok: b.check === 47 }), remoteDeny: () => info({ ok: true }),
    remoteSetControl: () => info({ ok: true }), remoteRemove: () => info({ ok: true }),
    remoteRemovePairing: () => info({ ok: true }),
  } });
  const r = win.rig.remote;
  assert.equal(r.tier('d1'), null, 'nothing known before the first info');
  assert.equal(plain(await r.info()).v2, true);
  assert.equal(r.tier('d1'), 'control');
  assert.equal(r.tier('d2'), 'trusted');
  assert.equal(r.tier('d3'), null);
  assert.equal(r.tier('__proto__'), null, 'own entries only');
  assert.equal(plain(await r.setFullRemote('yes')).fullRemote, false, 'only true switches it on');
  assert.equal(plain(await r.setFullRemote(true)).fullRemote, true);
  assert.equal(plain(await r.allow('d1', 47)).ok, true);
  assert.equal(plain(await r.allow('d1', 12)).ok, false, 'the server decides on the number');
  assert.match(plain(await r.allow('d1', '47')).error, /no such request/, 'a number, not a string');
  assert.match(plain(await r.allow('', 47)).error, /no such request/);
  await r.deny('d1');
  await r.setControl('d2');
  await r.setTier('d2', 'control');
  assert.match(plain(await r.setTier('d2', 'trusted')).error, /Allow raises a tier/, 'R2: never up');
  await r.remove('d1');
  await r.removePairing('p3');
  assert.match(plain(await r.removePairing(7)).error, /no such pairing/);
  assert.match(plain(await r.remove(null)).error, /no such device/);
  const calls = handler.calls.filter((c) => c.m !== 'remoteInfo');
  assert.deepEqual(calls.map((c) => c.m), ['remoteSetFull', 'remoteSetFull', 'remoteAllow', 'remoteAllow',
    'remoteDeny', 'remoteSetControl', 'remoteSetControl', 'remoteRemove', 'remoteRemovePairing']);
  assert.deepEqual(plain(calls[2]), { device: 'd1', check: 47, m: 'remoteAllow' });
  assert.deepEqual(plain(calls[8]), { id: 'p3', m: 'remoteRemovePairing' });
  // an info with no devices (v2 off) empties the map
  win.__rigShell.remoteInfo(JSON.stringify({ on: true }));
  assert.equal(r.tier('d2'), null);
});

test('full remote: remoteTiers pushes, delivered messages (`now` for the map), publish / reply', async () => {
  const { win, handler, warns } = loadShell({ handlers: { remotePublish: () => ({ ok: true }),
    remoteReply: () => ({ ok: true }) } });
  const r = win.rig.remote;
  win.__rigShell.remoteTiers('{"d1":"trusted","d2":"control","d3":"admin","":"trusted"}');
  assert.equal(r.tier('d1'), 'trusted');
  assert.equal(r.tier('d2'), 'control');
  assert.equal(r.tier('d3'), null, 'only the two tiers');
  win.__rigShell.remoteTiers('[1,2]'); // ignored
  win.__rigShell.remoteTiers('nope');
  assert.equal(r.tier('d1'), 'trusted');
  const got = [];
  const off = r.onRemote((from, msg) => got.push([plain(from), msg]));
  r.onRemote(() => { throw new Error('x'); });
  // RigBus: a message the server stamped trusted, its device made control since: tier control, now control
  win.__rigShell.remoteV2('{"device":"d1","tier":"control","name":"iPhone","now":"control"}', '{"t":"op","id":"c1"}');
  assert.equal(r.tier('d1'), 'control', 'the delivery reading wins over the older push');
  // a message stamped control from a device trusted since: tier stays control, the map learns trusted
  win.__rigShell.remoteV2('{"device":"d2","tier":"control","name":"iPad","now":"trusted"}', '{"t":"cmd","id":"c2"}');
  assert.equal(r.tier('d2'), 'trusted');
  win.__rigShell.remoteV2('{"device":null}', '{"t":"need","what":"snapshot"}'); // a server notice
  win.__rigShell.remoteV2('{"device":"d9","tier":"root"}', '{}'); // never delivered: no such tier
  win.__rigShell.remoteV2('not json', '{}');
  win.__rigShell.remoteV2('{"device":"d1","tier":"control"}', { t: 'op' }); // the message must be text
  off();
  win.__rigShell.remoteV2('{"device":"d1","tier":"control"}', '{"t":"act"}');
  assert.deepEqual(got.map((g) => g[0].device), ['d1', 'd2', null]);
  assert.equal(got[1][0].tier, 'control', 'never raised');
  assert.equal(got[0][1], '{"t":"op","id":"c1"}');
  assert.equal(warns.filter((w) => /remote message handler failed/.test(w[0])).length, 4, 'a throwing cb is contained');
  await r.remotePublish('{"t":"patch","seq":3}');
  await r.remotePublish({ t: 'ctl', seq: 3 });
  await r.remoteReply('d1', '{"t":"ack","id":"c1","ok":true}');
  assert.match(plain(await r.remoteReply('', '{}')).error, /no such device/);
  assert.deepEqual(handler.calls.map((c) => [c.m, c.device ?? null, c.json]), [
    ['remotePublish', null, '{"t":"patch","seq":3}'], ['remotePublish', null, '{"t":"ctl","seq":3}'],
    ['remoteReply', 'd1', '{"t":"ack","id":"c1","ok":true}']]);
});

test('full remote: the screen lock from pushes and from info, onScreenLocked only on a change', async () => {
  const { win } = loadShell({ handlers: { remoteInfo: () => ({ on: true, screenLocked: true }) } });
  const r = win.rig.remote;
  const seen = [];
  const off = r.onScreenLocked((on) => seen.push(on));
  assert.equal(r.screenLocked(), false, 'unlocked until told');
  win.__rigShell.remoteScreenLocked(true);
  win.__rigShell.remoteScreenLocked(true); // no change
  win.__rigShell.remoteScreenLocked('yes'); // ignored
  assert.equal(r.screenLocked(), true);
  win.__rigShell.remoteScreenLocked(false);
  await r.info(); // RigBus adds screenLocked to every info
  assert.equal(r.screenLocked(), true);
  off();
  win.__rigShell.remoteScreenLocked(false);
  assert.deepEqual(seen, [true, false, true]);
  assert.equal(r.screenLocked(), false);
});

test('D52: allowScope (grant less), setCharts / setTier charts (lowering), setPhonesCanApprove; charts in the map',
  async () => {
    const { win, handler } = loadShell({ handlers: {
      remoteAllowScope: (b) => ({ on: true, v2: true, ok: true, devices: [{ id: b.device, tier: b.scope === 'charts'
        ? 'charts' : 'trusted' }] }),
      remoteSetCharts: (b) => ({ on: true, v2: true, ok: true, devices: [{ id: b.device, tier: 'charts' }] }),
      remoteSetPhonesCanApprove: (b) => ({ on: true, phonesCanApprove: b.on }),
    } });
    const r = win.rig.remote;
    assert.equal(plain(await r.allowScope('d1', 47, 'charts')).ok, true);
    assert.equal(r.tier('d1'), 'charts', 'the tier map keeps charts');
    assert.match(plain(await r.allowScope('d1', 47, 'admin')).error, /no such request/);
    assert.match(plain(await r.allowScope('d1', '47', 'charts')).error, /no such request/);
    await r.setCharts('d2');
    await r.setTier('d3', 'charts');
    assert.match(plain(await r.setTier('d3', 'trusted')).error, /Allow raises a tier/);
    assert.equal(plain(await r.setPhonesCanApprove('yes')).phonesCanApprove, false, 'only true is on');
    assert.equal(plain(await r.setPhonesCanApprove(true)).phonesCanApprove, true);
    assert.deepEqual(handler.calls.map((c) => plain(c)), [
      { device: 'd1', check: 47, scope: 'charts', m: 'remoteAllowScope' },
      { device: 'd2', m: 'remoteSetCharts' }, { device: 'd3', m: 'remoteSetCharts' },
      { on: false, m: 'remoteSetPhonesCanApprove' }, { on: true, m: 'remoteSetPhonesCanApprove' }]);
    win.__rigShell.remoteV2('{"device":"d5","tier":"charts","name":"Guest","now":"charts"}', '{"t":"op","id":"c"}');
    assert.equal(r.tier('d5'), 'charts');
  });
