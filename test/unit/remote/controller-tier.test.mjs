// Full remote (D49, REMOTE-FULL §4.6): handleCommand's tier option. A trusted device (Allow at the Mac) works
// under Perform Lock; its command list stays D34's; the tier never comes from the command itself.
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

test('handleCommand {tier:"trusted"} passes under Lock; control and no tier are refused', async () => {
  const { store, ctl, refused } = await setup();
  store.set('settings.performLock', true);
  await settle();
  const before = store.currentSong().id;
  assert.equal(ctl.handleCommand({ v: 1, type: 'nextSong', via: 'remote' }, { tier: 'control' }), false);
  assert.equal(ctl.handleCommand({ v: 1, type: 'nextSong', via: 'remote' }), false);
  assert.equal(ctl.handleCommand({ v: 1, type: 'nextSong', via: 'remote', tier: 'trusted' }), false,
    'a tier inside the command is not the option (bus.js refuses unknown fields or the gate ignores it)');
  assert.equal(ctl.handleCommand({ v: 1, type: 'nextSong', via: 'remote' }, { tier: 'Trusted' }), false);
  await settle();
  assert.equal(store.currentSong().id, before);
  assert.equal(ctl.handleCommand({ v: 1, type: 'nextSong', via: 'remote' }, { tier: 'trusted' }), true);
  await settle();
  assert.notEqual(store.currentSong().id, before, 'trusted steps the song under Lock');
  assert.ok(refused.every((r) => r.reason === 'locked'));
});

test('handleCommand {tier:"trusted"} keeps D34\'s command list', async () => {
  const { store, ctl, refused } = await setup();
  for (const cmd of [{ type: 'master', value: 0 }, { type: 'lowResource', on: true }, { type: 'openMain' }]) {
    assert.equal(ctl.handleCommand({ v: 1, ...cmd, via: 'remote' }, { tier: 'trusted' }), false, cmd.type);
  }
  assert.equal(refused.length, 3);
  assert.ok(refused.every((r) => r.reason === 'not-allowed'));
  assert.equal(store.get().settings.lowResource, false);
});
