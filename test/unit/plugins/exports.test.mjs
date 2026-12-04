// Lane PL7 step 4 (plugins permissions.md `exports`, api.md §9.4): an integration's export as a learned pedal or MIDI
// button. The id is `plugin:<plugin id>:<export name>` (shared/learn.js); the store keeps it as a button mapping;
// controller.js learns it like a button and, on a press, asks window.rig.plugins.invoke (the Mac host, developer
// switch on) to send `action.invoke {name}`. The host's own checks (an exported name, a running integration, Pause
// all, 5/s, 4 unanswered) are RigInvokeGate's (native/apple/tests/plugins/net.swift) and the self-test's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { pluginControl, isPluginControl } from '../../../app/js/shared/learn.js';
import { customLearnIds, learnName } from '../../../app/js/views/settings.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from '../../phase1/shell/helpers.mjs';

const ID = 'plugin:org.setflow.follow:next';

async function setup(rig) {
  const store = makeStore();
  const engine = fakeEngine();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig, timers: fakeTimers(), now: () => 1000 });
  await ctl.start();
  return { store, midi, ctl, engine };
}
/** A Mac host's rig.plugins: `live` = the export controls it lists (pl7-skeptic S1). */
const host = (invoke, live = [ID]) => ({ plugins: { invoke, hasExport: (c) => live.includes(c) } });

test('pluginControl: the manifest\'s id and export-name patterns, nothing else', () => {
  assert.deepEqual(pluginControl(ID), { plugin: 'org.setflow.follow', name: 'next' });
  assert.deepEqual(pluginControl('plugin:a.b:x.y-z'), { plugin: 'a.b', name: 'x.y-z' });
  for (const bad of ['plugin:org.x', 'plugin:x:next', 'plugin:Org.x:next', 'plugin:org.x-:next', 'plugin:org.x:1a',
    'plugin:org.x:next:more', 'plugin:org.x:' + 'a'.repeat(65), `plugin:${'a'.repeat(30)}.${'b'.repeat(34)}:n`,
    'nextSong', 'slots.0.gain', '', null, 7]) {
    assert.equal(pluginControl(bad), null, String(bad));
    assert.equal(isPluginControl(bad), false, String(bad));
  }
});

test('store: a plugin export takes a note or a CC (a button); a malformed id is refused as before', () => {
  const s = makeStore({ warn: () => {} });
  assert.equal(s.setMidiLearn(ID, { note: 40, channel: 0 }), true);
  assert.equal(s.setMidiLearn('plugin:org.x:prev', { cc: 80, channel: null }), true);
  assert.deepEqual(s.get().settings.midiLearn[ID], { note: 40, channel: 0 });
  assert.equal(s.setMidiLearn('plugin:x:next', { note: 41, channel: 0 }), false);
  assert.equal(s.setMidiLearn(ID, { cc: 64, channel: 0 }), false, 'CC64 stays the sustain pedal');
  assert.equal(s.setMidiLearn(ID, null), true);
  assert.equal(s.get().settings.midiLearn[ID], undefined);
});

test('controller: learn() takes a plugin export as a button; a press invokes it once, a release nothing', async () => {
  const calls = [];
  const rig = host(async (id, name) => { calls.push([id, name]); return { ok: true }; });
  const { store, midi, ctl } = await setup(rig);
  const p = ctl.learn(ID);
  assert.equal(midi.learning, ID);
  midi._inject([0x90, 62, 100]);
  assert.deepEqual(await p, { note: 62, channel: 0 });
  assert.deepEqual(store.get().settings.midiLearn[ID], { note: 62, channel: 0 });
  midi._inject([0x90, 62, 100]);
  midi._inject([0x80, 62, 0]);
  midi._inject([0x90, 62, 90]);
  midi._inject([0x90, 62, 0]); // a note-on at 0 is a release
  await tick();
  assert.deepEqual(calls, [['org.setflow.follow', 'next'], ['org.setflow.follow', 'next']]);
  // Perform Lock: a plugin's declared export still fires (DECISIONS Q3 (a)), as learned buttons do
  store.set('settings.performLock', true);
  await tick();
  midi._inject([0x80, 62, 0]);
  midi._inject([0x90, 62, 100]);
  await tick();
  assert.equal(calls.length, 3);
});

test('controller: a CC footswitch on an export; no rig.plugins (Chrome, the switch off) is a quiet no-op', async () => {
  const calls = [];
  const rig = host((id, name) => { calls.push([id, name]); return { ok: false, code: 'stopped' }; });
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    const { store, midi } = await setup(rig);
    store.setMidiLearn(ID, { cc: 80, channel: null });
    midi._inject([0xb0, 80, 127]);
    midi._inject([0xb0, 80, 0]);
    await tick();
    await tick();
    assert.deepEqual(calls, [['org.setflow.follow', 'next']]);
    assert.ok(warned.some((w) => /plugin export not sent/.test(w)), 'a refusal is logged, never thrown');
    // pl7-skeptic N8: once per control, not once per press
    for (let i = 0; i < 5; i++) {
      midi._inject([0xb0, 80, 127]);
      midi._inject([0xb0, 80, 0]);
      await tick();
      await tick();
    }
    assert.equal(calls.length, 6);
    assert.equal(warned.filter((w) => /plugin export not sent/.test(w)).length, 1, warned.join('\n'));
    const none = await setup(null);
    none.store.setMidiLearn(ID, { note: 50, channel: null });
    none.midi._inject([0x90, 50, 100]);
    await tick();
  } finally {
    console.warn = warn;
  }
});

test('pl7-skeptic S1: a plugin mapping that can\'t fire is no mapping: its key plays, its CC passes', async () => {
  const notes = async (rig) => {
    const { store, midi, engine } = await setup(rig);
    store.setMidiLearn(ID, { note: 60, channel: null });
    store.setMidiLearn('plugin:org.x.y:cc', { cc: 1, channel: null });
    engine.clear();
    midi._inject([0x90, 60, 100]);
    midi._inject([0x80, 60, 0]);
    midi._inject([0xb0, 1, 100]); // the mod wheel, learned to an export: passes on unless that export is live
    await tick();
    return [engine.of('noteOn').length, engine.of('modWheel').length];
  };
  const live = [ID, 'plugin:org.x.y:cc'];
  assert.deepEqual(await notes(null), [1, 1], 'the switch off (no rig.plugins): the note plays');
  assert.deepEqual(await notes(host(async () => ({ ok: true }), [])), [1, 1], 'the plugin or its export gone');
  assert.deepEqual(await notes({ plugins: { invoke: async () => ({ ok: true }) } }), [1, 1], 'an older host');
  assert.deepEqual(await notes(host(async () => ({ ok: true }), live)), [0, 0], 'live: the export\'s buttons');
});

test('pl7-skeptic S1: the Learn table (and the v6 list, which follows it) lists plugin mappings, named raw', () => {
  const ml = { 'fx.delay.feedback': { cc: 21, channel: 0 }, nextSong: { note: 1, channel: 0 },
    [ID]: { note: 60, channel: null }, 'plugin:bad:x': { note: 2, channel: null } };
  assert.deepEqual(customLearnIds(ml), ['fx.delay.feedback', ID]);
  assert.equal(learnName(ID), 'Plugin org.setflow.follow: next');
});

test('pl7-skeptic S2: learning an export never takes the PANIC control; other buttons are named in replaced',
  async () => {
    const { store, midi, ctl } = await setup(host(async () => ({ ok: true })));
    store.setMidiLearn('panic', { cc: 85, channel: null });
    store.setMidiLearn('nextSong', { cc: 86, channel: null });
    let p = ctl.learn(ID);
    midi._inject([0xb0, 85, 127]);
    await tick();
    assert.equal(midi.learning, ID, 'the PANIC footswitch is passed over: the learn still waits');
    midi._inject([0xb0, 86, 127]);
    assert.deepEqual(await p, { cc: 86, channel: 0, replaced: ['nextSong'] });
    assert.deepEqual(store.get().settings.midiLearn.panic, { cc: 85, channel: null });
    // the knob-first path (learnCapture's `heard`) refuses it too
    p = await ctl.learn('plugin:org.x.y:other', { heard: { cc: 85, channel: 0 } });
    assert.deepEqual(p, { error: 'panic-control' });
    assert.deepEqual(store.get().settings.midiLearn.panic, { cc: 85, channel: null });
  });
