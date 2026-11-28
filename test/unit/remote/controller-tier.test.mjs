// Full remote (D49, REMOTE-FULL §4.6): handleRemoteCommand's tier (busv2-review N6: handleCommand, the bus's
// callback, takes no tier). A trusted device (Allow at the Mac) works under Perform Lock; its command list stays D34's;
// the tier never comes from the command itself. busv2-review Q1: tryBankSong / keepTrial take it the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from '../../phase1/shell/helpers.mjs';

async function setup() {
  const store = makeStore();
  const engine = fakeEngine();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  const refused = [];
  ctl.addEventListener('bus-refused', (e) => refused.push(e.detail));
  await ctl.start();
  await tick();
  return { store, ctl, refused };
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

test('handleRemoteCommand(cmd, "trusted") passes under Lock; control, no tier and handleCommand are refused',
  async () => {
    const { store, ctl, refused } = await setup();
    store.set('settings.performLock', true);
    await settle();
    const before = store.currentSong().id;
    const cmd = () => ({ v: 1, type: 'nextSong', via: 'remote' });
    assert.equal(ctl.handleRemoteCommand(cmd(), 'control'), false);
    assert.equal(ctl.handleRemoteCommand(cmd()), false);
    assert.equal(ctl.handleRemoteCommand(cmd(), 'Trusted'), false);
    assert.equal(ctl.handleRemoteCommand({ v: 1, type: 'nextSong', via: 'remote', tier: 'trusted' }), false,
      'a tier inside the command is not the parameter');
    // N6: the bus calls handleCommand(cmd, …); a second argument never lifts the Lock
    assert.equal(ctl.handleCommand(cmd(), { tier: 'trusted' }), false);
    assert.equal(ctl.handleCommand(cmd(), 'trusted'), false);
    await settle();
    assert.equal(store.currentSong().id, before);
    assert.equal(ctl.handleRemoteCommand(cmd(), 'trusted'), true);
    await settle();
    assert.notEqual(store.currentSong().id, before, 'trusted steps the song under Lock');
    assert.ok(refused.every((r) => r.reason === 'locked'));
    // only via:'remote' commands take the remote entry point
    assert.equal(ctl.handleRemoteCommand({ v: 1, type: 'nextSong' }, 'trusted'), false);
  });

test('handleRemoteCommand(cmd, "trusted") keeps D34\'s command list', async () => {
  const { store, ctl, refused } = await setup();
  for (const cmd of [{ type: 'master', value: 0 }, { type: 'lowResource', on: true }, { type: 'openMain' }]) {
    assert.equal(ctl.handleRemoteCommand({ v: 1, ...cmd, via: 'remote' }, 'trusted'), false, cmd.type);
  }
  assert.equal(refused.length, 3);
  assert.ok(refused.every((r) => r.reason === 'not-allowed'));
  assert.equal(store.get().settings.lowResource, false);
});

test('tryBankSong / keepTrial under Lock: refused for the Mac and control; {tier:"trusted"} passes (Q1)', async () => {
  const { store, ctl } = await setup();
  store.set('settings.performLock', true);
  await settle();
  assert.deepEqual(await ctl.tryBankSong('nope:x.json'), { ok: false, error: 'perform-locked' });
  assert.deepEqual(await ctl.tryBankSong('nope:x.json', { tier: 'control' }), { ok: false, error: 'perform-locked' });
  const t = await ctl.tryBankSong('nope:x.json', { tier: 'trusted' });
  assert.notEqual(t.error, 'perform-locked', 'past the Lock: refused for another reason (no such bank song here)');
  assert.equal(t.ok, false);
  // keepTrial answers no-trial before the Lock either way; the Lock rule is the same function (trustedTier)
  assert.deepEqual(await ctl.keepTrial({}, { tier: 'trusted' }), { ok: false, error: 'no-trial' });
});
