// PANIC2 skeptic review (native/docs/reviews/panic2-skeptic.md): the reviewer's S1 / S2 proofs, now the fixes' tests.
// - S1: one phone PANIC tap, handed to the page twice by the native server (round 3 S3-2: PANIC first, then the batch
//   queued before it, then `{"t":"cmd","cmd":"panic"}` again with no id), must stay a single PANIC whatever the gap.
//   The full remote page sends every PANIC with an id (transport.js request), so remote-host runs an id-less one as
//   a repeat (controller panic {count:false}): it panics, but never counts toward a double.
// - S2: the full remote hears of the stop (ctl.droneStopped): its scenes.view shows the drone off, as the Mac does;
//   its ON tile (scenes.take → cmd droneOn) brings it back without writing the song; and any store write of the
//   stopped song's drone.mode (a trusted phone's set, an import) ends the stop.
// - N5: the double PANIC's event names the stopped song and sound (the views' ON tile "last source").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController, PANIC2_SAME_MS } from '../../../app/js/controller.js';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import { createRemoteController } from '../../../app/remote/full/remote-controller.js';
import { createRemoteStore } from '../../../app/remote/full/remote-store.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';
import { fakeClock, fakeStorage } from '../../unit/remote/full-fakes.mjs';

async function setup(tier = 'trusted') {
  const store = makeStore();
  const engine = fakeEngine();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const clock = { t: 10_000 };
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => clock.t });
  await ctl.start();
  await tick();
  const out = [];
  const replies = [];
  const host = createRemoteHost({ store, controller: ctl, publish: (j) => out.push(JSON.parse(j)),
    reply: (device, j) => replies.push(JSON.parse(j)), tierOf: () => tier, now: () => clock.t, timers: fakeTimers() });
  const actions = [];
  ctl.addEventListener('action', (e) => { if (e.detail.type === 'panic') actions.push(e.detail); });
  return { store, engine, clock, ctl, host, out, replies, actions };
}
const droneOff = (engine) => engine.of('drone.configure').filter((c) => c[1].mode === 'off');
const droneOnCalls = (engine) => engine.of('drone.configure').filter((c) => c[1].mode !== 'off');
const from = (tier = 'trusted') => ({ device: 'p1', tier, session: 1 });

/** A full-remote phone on the host: remote-store + remote-controller, its requests run by remote-host. */
async function phone(h, tier = 'trusted') {
  let n = 0;
  const sent = [];
  const request = async (msg) => {
    const id = `c1-${++n}`;
    sent.push(msg);
    await h.host.receive(from(tier), { ...msg, id });
    return h.replies.find((r) => r.id === id) || { t: 'ack', id, ok: false, error: 'timeout' };
  };
  const clock = fakeClock();
  const rstore = createRemoteStore({ request, tier: () => tier, localStorage: fakeStorage(), timers: clock.timers,
    now: clock.now });
  const c = createRemoteController({ request, tier: () => tier, store: rstore, onRefuse: () => {} });
  const resync = async () => {
    h.out.length = 0;
    await h.host.receive(from(tier), { t: 'get', id: `g${++n}`, what: 'snapshot' });
    const snap = h.out.find((m) => m.t === 'snap');
    rstore.applySnap(snap);
    rstore.setTier(tier);
    c.onCtl(snap.ctl);
    return snap;
  };
  await resync();
  return { c, rstore, sent, resync };
}

test('S1: one phone PANIC + the server\'s S3-2 trailing copy (no id) stays a single PANIC, whatever the gap',
  async () => {
    const { engine, clock, ctl, host } = await setup();
    try {
      engine.clear();
      // the hand-out: the PANIC first (with its id) ...
      await host.receive(from(), { t: 'cmd', id: 'a1', cmd: 'panic' });
      // ... the message the phone sent just before it (a fader op, a droneOn ...) runs on the page meanwhile ...
      clock.t += PANIC2_SAME_MS + 40;
      // ... then remote_server.cpp kPanicAgain: the same press again, no id
      await host.receive(from(), { t: 'cmd', cmd: 'panic' });
      assert.equal(engine.of('allNotesOff').length, 2, 'both run (PANIC always runs)');
      assert.equal(droneOff(engine).length, 0, 'one tap on the phone must leave the drone (a single PANIC)');
      // the copy armed nothing either: an id-less PANIC, then a real press 400 ms later, is one press
      clock.t += 5000;
      await host.receive(from(), { t: 'cmd', cmd: 'panic' });
      clock.t += 400;
      await host.receive(from(), { t: 'cmd', id: 'a2', cmd: 'panic' });
      assert.equal(droneOff(engine).length, 0, 'an id-less copy never starts a double');
      // `act panic` without an id (S2-2's form) is a repeat too
      clock.t += 5000;
      await host.receive(from(), { t: 'act', id: 'a3', fn: 'panic', args: [] });
      clock.t += 300;
      await host.receive(from(), { t: 'act', fn: 'panic', args: [] });
      assert.equal(droneOff(engine).length, 0);
      assert.equal(engine.of('allNotesOff').length, 6);
      // a real double tap on the phone (two ids), with the server's copy between them, still stops the drone
      clock.t += 5000;
      await host.receive(from(), { t: 'cmd', id: 'a4', cmd: 'panic' });
      clock.t += 150;
      await host.receive(from(), { t: 'cmd', cmd: 'panic' });
      clock.t += 300;
      await host.receive(from('control'), { t: 'cmd', id: 'a5', cmd: 'panic' });
      assert.equal(droneOff(engine).length, 1, 'two taps: the drone stops');
      // the controller's own entry points: handleRemoteCommand {repeat} and panic({count:false})
      assert.equal(ctl.menuBarState().droneOn, false);
    } finally {
      ctl.dispose();
    }
  });

test('S2: after a double PANIC the full remote shows the drone off; its ON tile brings it back, nothing written',
  async () => {
    for (const tier of ['trusted', 'control']) {
      const h = await setup(tier);
      const { store, engine, clock, ctl, actions } = h;
      try {
        const song = store.currentSong();
        const p = await phone(h, tier);
        assert.equal(p.c.scenes.view(p.rstore.getSong(song.id)).drone.mode, 'synth', 'before: on');
        ctl.panic();
        clock.t += 400;
        ctl.panic();
        assert.equal(ctl.menuBarState().droneOn, false, 'the Mac: off');
        const snap = await p.resync();
        assert.equal(snap.ctl.droneStopped, song.id, 'the ctl carries the stop');
        assert.equal(snap.lib.songs[song.id].drone.mode, 'synth', 'the library mirror is not edited');
        assert.equal(ctl.droneStopped(), song.id);
        assert.equal(p.c.scenes.view(p.rstore.getSong(song.id)).drone.mode, 'off', tier + ': the phone shows off');
        // N5 (after the S2 checks, R2-N1): the event names the song and the sound it stopped
        assert.deepEqual(actions.at(-1), { type: 'panic', drone: 'stopped', id: song.id, mode: 'synth' });
        // the phone's v6 ON tile: scenes.take(drone.mode, its sound) first (as v6/perform.js setSong)
        engine.clear();
        p.sent.length = 0;
        const taken = p.c.scenes.take(`songs.${song.id}.drone.mode`, 'synth');
        assert.equal(taken, true, tier + ': taken, the view writes nothing');
        await tick();
        assert.deepEqual(p.sent, [{ t: 'cmd', cmd: 'droneOn' }], tier + ': the Mac\'s droneOn');
        assert.deepEqual(droneOnCalls(engine).map((c) => c[1].mode), ['synth'], tier + ': the drone plays again');
        assert.equal(store.currentSong(), song, tier + ': the song is not written');
        assert.equal(ctl.droneStopped(), null);
        const snap2 = await p.resync();
        assert.equal(snap2.ctl.droneStopped, null);
        assert.equal(p.c.scenes.view(p.rstore.getSong(song.id)).drone.mode, 'synth', tier + ': the phone shows on');
      } finally {
        ctl.dispose();
      }
    }
  });

test('S2b: any store write of the stopped song\'s drone.mode (a trusted phone\'s set, an import) ends the stop',
  async () => {
    const { store, engine, clock, ctl } = await setup();
    try {
      const song = store.currentSong();
      ctl.panic();
      clock.t += 400;
      ctl.panic();
      // an older phone that still shows ON: its first tap turns it "off" (a real write of the song) ...
      store.set(`songs.${song.id}.drone.mode`, 'off');
      await tick();
      // ... and its second tap turns it "on" again
      engine.clear();
      store.set(`songs.${song.id}.drone.mode`, 'synth');
      await tick();
      assert.equal(store.currentSong().drone.mode, 'synth', 'the song (and the phone) say on');
      assert.equal(droneOnCalls(engine).length, 1, 'the drone plays again when the song is set on');
      assert.equal(ctl.menuBarState().droneOn, true);
      assert.equal(ctl.droneStopped(), null, 'the write ended the stop');
      // stopped again, then a write of another sound (Edit, a raw set): that sound plays
      clock.t += 5000;
      ctl.panic();
      clock.t += 400;
      ctl.panic();
      engine.clear();
      store.set(`songs.${song.id}.drone.mode`, 'files');
      await tick();
      assert.deepEqual(droneOnCalls(engine).map((c) => c[1].mode), ['files']);
      assert.equal(ctl.scenes.view(store.currentSong()).drone.mode, 'files');
      // a write of another drone field (the level) is not a turn-on: the stop stays
      store.set(`songs.${song.id}.drone.mode`, 'synth');
      await tick();
      clock.t += 5000;
      ctl.panic();
      clock.t += 400;
      ctl.panic();
      engine.clear();
      store.set(`songs.${song.id}.drone.gain`, 0.3);
      await tick();
      assert.equal(droneOnCalls(engine).length, 0, 'still stopped');
      assert.equal(ctl.droneStopped(), song.id);
    } finally {
      ctl.dispose();
    }
  });

test('R2-N2: a phone / popover droneToggle while stopped lifts the stop and never writes a scene\'s sound into the song',
  async () => {
    const { store, engine, clock, ctl } = await setup();
    try {
      const song = store.currentSong();
      // snapshot 0 holds the drone on 'files'; the song's own drone is 'synth'
      store.set(`songs.${song.id}.drone.mode`, 'files');
      await tick();
      assert.ok(ctl.scenes.save(0));
      assert.ok(ctl.scenes.go(null));
      store.set(`songs.${song.id}.drone.mode`, 'synth');
      await tick();
      assert.ok(ctl.scenes.go(0));
      assert.equal(ctl.scenes.view(store.currentSong()).drone.mode, 'files', 'the snapshot plays its own sound');
      // double PANIC under snapshot 0 (lastDroneOnMode = 'files'), then a step to the song's own levels
      ctl.panic();
      clock.t += 400;
      ctl.panic();
      assert.ok(ctl.scenes.go(null));
      engine.clear();
      // a control phone's Drone tile (D34 droneOn), and the menu-bar popover's toggle
      assert.equal(ctl.handleRemoteCommand({ v: 1, type: 'droneToggle', on: true, via: 'remote' }, 'control'), true);
      assert.equal(store.getSong(song.id).drone.mode, 'synth', 'the song is not edited');
      assert.deepEqual(droneOnCalls(engine).map((c) => c[1].mode), ['synth'], 'the song\'s own drone plays again');
      assert.equal(ctl.droneStopped(), null);
      // the same through the popover's plain toggle
      clock.t += 5000;
      ctl.panic();
      clock.t += 400;
      ctl.panic();
      engine.clear();
      assert.equal(ctl.handleCommand({ v: 1, type: 'droneToggle' }), true);
      assert.equal(store.getSong(song.id).drone.mode, 'synth', 'the song is not edited');
      assert.deepEqual(droneOnCalls(engine).map((c) => c[1].mode), ['synth']);
    } finally {
      ctl.dispose();
    }
  });
