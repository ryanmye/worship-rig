// PANIC2 (Ryan 2026-12-02, U9 #7: "double panic should stop drone").
// - One PANIC: exactly today's (allNotesOff; a drone the song has on keeps going, release notes 1.1.0).
// - A second PANIC PANIC2_SAME_MS..PANIC2_WINDOW_MS after the first, from any source or a mix (the Perform button /
//   ctl.panic, a learned MIDI control, the bus, the phone remote, the menu, the keys), also stops the drone: the
//   drone's own fade (drone.configure {mode:'off'}), transient (the song's drone.mode is not written), shown off.
// - Two PANICs further apart than the window, or closer than PANIC2_SAME_MS (one press, bounced), leave the drone.
// - The drone comes back with the ON tile / scenes.take / the bus droneToggle, or with the next song commit.
// The controller's clock is injected (o.now): no real sleeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController, PANIC2_WINDOW_MS, PANIC2_SAME_MS } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, key, tick } from './helpers.mjs';

async function setup() {
  const store = makeStore();
  const engine = fakeEngine();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const clock = { t: 10_000 };
  const doc = fakeDoc();
  const ctl = createController({ store, engine, midi, recorder: null, doc, nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => clock.t });
  const warns = [];
  const actions = [];
  const scenes = [];
  ctl.addEventListener('warn', (e) => warns.push(e.detail.message));
  ctl.addEventListener('action', (e) => { if (e.detail.type === 'panic') actions.push(e.detail); });
  ctl.addEventListener('scene', () => scenes.push(1));
  await ctl.start();
  await tick();
  return { store, engine, midi, clock, doc, ctl, warns, actions, scenes };
}
const droneCalls = (engine) => engine.calls.filter((c) => c[0].startsWith('drone.'));
const DRONE_OFF = (engine) => droneCalls(engine).filter((c) => c[0] === 'drone.configure' && c[1].mode === 'off');

test('PANIC2: a single PANIC is today\'s; a second within the window also stops the drone (its fade, transient)', async () => {
  const { store, engine, clock, ctl, warns, actions, scenes } = await setup();
  try {
    const song = store.currentSong();
    assert.equal(song.drone.mode, 'synth', 'the factory song plays a drone');
    engine.clear();
    ctl.panic();
    assert.deepEqual(engine.calls, [['allNotesOff']], 'one PANIC: allNotesOff only, the drone keeps going');
    assert.deepEqual(actions, [{ type: 'panic' }]);
    assert.equal(ctl.menuBarState().droneOn, true);
    clock.t += 400; // a double press
    engine.clear();
    ctl.panic();
    assert.deepEqual(engine.calls.map((c) => c[0]), ['allNotesOff', 'drone.configure'], 'PANIC first, then the drone');
    // DRONEPAD (D62): applyDrone's configure carries the pad instrument (null = none); DRONESPEED (D63): and the pad
    // Speed (1 = none)
    assert.deepEqual(engine.calls[1][1], { ...song.drone, mode: 'off', instrument: null, padSpeed: 1 },
      'the ON tile\'s path: the drone\'s own fade');
    assert.deepEqual(actions.at(-1), { type: 'panic', drone: 'stopped', id: song.id, mode: 'synth' });
    assert.equal(store.currentSong().drone.mode, 'synth', 'transient: the song is not edited');
    assert.equal(store.currentSong(), song, 'nothing written');
    assert.equal(ctl.scenes.view(song).drone.mode, 'off', 'the views show the drone off');
    assert.equal(ctl.menuBarState().droneOn, false, 'the menu bar / remote state too');
    assert.ok(scenes.length >= 1, 'the views are told to re-read (scene event)');
    // a third PANIC right after: today's PANIC (the drone is off; the count started again)
    clock.t += 300;
    engine.clear();
    ctl.panic();
    assert.deepEqual(engine.calls, [['allNotesOff']]);
    // edits meanwhile do not bring it back
    store.set(`songs.${song.id}.drone.gain`, 0.4);
    await tick();
    assert.deepEqual(DRONE_OFF(engine), []);
    assert.equal(engine.of('drone.configure').filter((c) => c[1].mode !== 'off').length, 0, 'still stopped');
    assert.equal(ctl.menuBarState().droneOn, false);
    assert.deepEqual(warns, []);
  } finally {
    ctl.dispose();
  }
});

test('PANIC2: two PANICs further apart than the window, or one bounced press, leave the drone', async () => {
  const { store, engine, clock, ctl, actions } = await setup();
  try {
    engine.clear();
    ctl.panic();
    clock.t += PANIC2_WINDOW_MS + 1;
    ctl.panic();
    clock.t += PANIC2_WINDOW_MS + 500;
    ctl.panic();
    assert.deepEqual(engine.calls, [['allNotesOff'], ['allNotesOff'], ['allNotesOff']], 'too far apart: today\'s');
    // one press delivered twice / a footswitch bounce: the same press
    clock.t += PANIC2_WINDOW_MS + 1;
    ctl.panic();
    clock.t += PANIC2_SAME_MS - 1;
    ctl.panic();
    assert.deepEqual(droneCalls(engine), [], 'never the drone');
    assert.ok(actions.every((a) => a.drone === undefined));
    assert.equal(ctl.menuBarState().droneOn, true);
    // the window's edge counts (≤), measured from the counted press (the bounce did not move it)
    clock.t += PANIC2_WINDOW_MS - (PANIC2_SAME_MS - 1);
    ctl.panic();
    assert.equal(DRONE_OFF(engine).length, 1, 'exactly the window after the counted press: a double');
    assert.equal(store.currentSong().drone.mode, 'synth');
  } finally {
    ctl.dispose();
  }
});

test('PANIC2: a mix of sources counts (learned MIDI, bus, phone remote, menu, keys)', async () => {
  const { store, engine, midi, clock, doc, ctl } = await setup();
  try {
    store.setMidiLearn('panic', { cc: 30, channel: 0 });
    const press = () => {
      midi._inject([0xb0, 30, 127]);
      midi._inject([0xb0, 30, 0]);
    };
    // learned footswitch twice
    engine.clear();
    press();
    clock.t += 300;
    press();
    assert.equal(engine.of('allNotesOff').length, 2);
    assert.equal(DRONE_OFF(engine).length, 1, 'a learned PANIC footswitch pressed twice stops the drone');
    assert.ok(ctl.scenes.take(`songs.${store.currentSong().id}.drone.mode`, 'synth'), 'back on (the ON tile\'s path)');
    // footswitch, then the phone remote (PANIC works under Lock too)
    store.set('settings.performLock', true);
    await tick();
    clock.t += 5000;
    engine.clear();
    press();
    clock.t += 900;
    assert.equal(ctl.handleRemoteCommand({ v: 1, type: 'panic', via: 'remote' }, 'control'), true);
    assert.equal(DRONE_OFF(engine).length, 1, 'MIDI then the remote');
    store.set('settings.performLock', false);
    await tick();
    assert.equal(ctl.handleCommand({ v: 1, type: 'droneToggle' }), true, 'the popover / remote toggle turns it on');
    assert.equal(ctl.menuBarState().droneOn, true);
    // the menu-bar popover / global hotkey (bus) then the app menu (⌘.)
    clock.t += 5000;
    engine.clear();
    assert.equal(ctl.handleCommand({ v: 1, type: 'panic' }), true);
    clock.t += 1200;
    ctl.onMenu('panic');
    assert.equal(DRONE_OFF(engine).length, 1, 'bus then menu');
    assert.equal(ctl.menuBarState().droneOn, false);
    ctl.handleCommand({ v: 1, type: 'droneToggle', on: true });
    // Esc, then the on-screen button (ctl.panic)
    clock.t += 5000;
    engine.clear();
    const kd = (props) => {
      key(doc, 'keydown', props);
      key(doc, 'keyup', props);
    };
    kd({ code: 'Escape', key: 'Escape' });
    clock.t += 250;
    ctl.panic();
    assert.equal(engine.of('allNotesOff').length, 2);
    assert.equal(DRONE_OFF(engine).length, 1, 'Esc then the button');
    assert.equal(store.currentSong().drone.mode, 'synth', 'never written');
  } finally {
    ctl.dispose();
  }
});

test('PANIC2: turning the drone on again, and the next song, work as today', async () => {
  const { store, engine, clock, ctl } = await setup();
  try {
    const song = store.currentSong();
    ctl.panic();
    clock.t += 500;
    ctl.panic();
    assert.equal(ctl.scenes.view(song).drone.mode, 'off');
    // the ON tile (Perform / Edit: scenes.take first): the song's sound comes back, nothing written
    engine.clear();
    assert.equal(ctl.scenes.take(`songs.${song.id}.drone.mode`, 'synth'), true);
    assert.deepEqual(engine.of('drone.configure').map((c) => c[1].mode), ['synth'], 'on again');
    assert.equal(store.currentSong(), song, 'nothing written');
    assert.equal(ctl.menuBarState().droneOn, true);
    // stopped again, then another sound chosen: on, then the view writes the song as today
    clock.t += 5000;
    ctl.panic();
    clock.t += 500;
    ctl.panic();
    engine.clear();
    assert.equal(ctl.scenes.take(`songs.${song.id}.drone.mode`, 'files'), false, 'not this sound: the view writes it');
    store.set(`songs.${song.id}.drone.mode`, 'files');
    await tick();
    assert.equal(engine.of('drone.configure').at(-1)[1].mode, 'files');
    assert.equal(ctl.menuBarState().droneOn, true);
    store.set(`songs.${song.id}.drone.mode`, 'synth');
    await tick();
    // stopped, then the next song: its drone plays (the switch configures it with force)
    clock.t += 5000;
    ctl.panic();
    clock.t += 500;
    ctl.panic();
    const order = store.get().songOrder;
    const next = order.find((id) => id !== song.id && store.getSong(id).drone.mode !== 'off');
    assert.ok(next, 'a second song with a drone');
    engine.clear();
    store.selectSongId(next);
    await tick();
    await tick();
    assert.equal(ctl.status.songId, next);
    assert.notEqual(engine.of('drone.configure').at(-1)[1].mode, 'off', 'the next song\'s drone plays');
    assert.equal(ctl.menuBarState().droneOn, true);
    // and the first song, selected again, plays its drone too
    engine.clear();
    store.selectSongId(song.id);
    await tick();
    await tick();
    assert.equal(engine.of('drone.configure').at(-1)[1].mode, 'synth');
    assert.equal(ctl.scenes.view(store.currentSong()).drone.mode, 'synth');
  } finally {
    ctl.dispose();
  }
});

test('PANIC2: a drone a scene holds on stops too, and stays off across scene steps until turned on', async () => {
  const { store, engine, clock, ctl } = await setup();
  try {
    const cur = store.currentSong();
    assert.ok(ctl.scenes.save(0)); // drone on
    assert.ok(ctl.scenes.go(null));
    store.set(`songs.${cur.id}.drone.mode`, 'off');
    await tick();
    assert.ok(ctl.scenes.go(0));
    assert.equal(engine.of('drone.configure').at(-1)[1].mode, 'synth', 'the snapshot turns it on');
    engine.clear();
    ctl.panic();
    clock.t += 700;
    ctl.panic();
    assert.equal(DRONE_OFF(engine).length, 1);
    assert.ok(ctl.scenes.go(null));
    assert.ok(ctl.scenes.go(0));
    assert.equal(DRONE_OFF(engine).length, 1, 'no drone call: it stays off');
    assert.equal(engine.of('drone.configure').filter((c) => c[1].mode !== 'off').length, 0);
    assert.equal(ctl.handleCommand({ v: 1, type: 'droneToggle' }), true);
    assert.equal(engine.of('drone.configure').at(-1)[1].mode, 'synth', 'the scene\'s drone again');
    assert.equal(store.currentSong().drone.mode, 'off', 'the song\'s own drone untouched');
  } finally {
    ctl.dispose();
  }
});
