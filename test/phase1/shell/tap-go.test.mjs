// TAPGO (Ryan 2026-12-03: "create a setting option for switching songs to switch between click+go and just click";
// DECISIONS D6 amendment): settings.songTapAction, 'switch' or absent ('cue', D6's default), and controller.tapSong,
// the one entry point the setlist taps (old Perform's strip, the v6 Setlist module, the full remote's copy) use.
// Store: default, validation, migrate idempotence, unknown fields kept. Controller: both modes; with "Play it at once"
// a cue clears, GO still plays the next song, and Next / Prev, a learned footswitch and Program Change are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import {
  migrate, songTapOf, SONG_TAP_ACTIONS, SONG_TAP_DEFAULT, SCHEMA, programChangeOf,
} from '../../../app/js/store.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, key, tick } from './helpers.mjs';

// ---------------------------------------------------------------------------------------------- store
test('TAPGO store: absent reads cue (D6 default); only switch is stored; cue / null fold to absent', () => {
  assert.deepEqual([...SONG_TAP_ACTIONS], ['cue', 'switch']);
  assert.equal(SONG_TAP_DEFAULT, 'cue');
  assert.equal(songTapOf({}), 'cue');
  assert.equal(songTapOf(null), 'cue');
  assert.equal(songTapOf(undefined), 'cue');
  assert.equal(songTapOf({ songTapAction: 'switch' }), 'switch');
  assert.equal(songTapOf({ songTapAction: 'cue' }), 'cue');
  assert.equal(songTapOf({ songTapAction: 'jump' }), 'cue');
  const s = makeStore();
  assert.equal('songTapAction' in s.get().settings, false, 'a new library has none');
  assert.equal(s.set('settings.songTapAction', 'switch'), true);
  assert.equal(s.get().settings.songTapAction, 'switch');
  for (const bad of ['jump', 1, true, {}, ['switch'], 'Switch']) {
    assert.equal(s.set('settings.songTapAction', bad), false, `refused: ${JSON.stringify(bad)}`);
    assert.equal(s.get().settings.songTapAction, 'switch', 'unchanged');
  }
  assert.equal(s.set('settings.songTapAction.x', 'switch'), false, 'no deeper path');
  assert.equal(s.set('settings.songTapAction', 'cue'), true);
  assert.equal('songTapAction' in s.get().settings, false, 'cue is the default: absent');
  s.set('settings.songTapAction', 'switch');
  assert.equal(s.set('settings.songTapAction', null), true);
  assert.equal('songTapAction' in s.get().settings, false);
});

test('TAPGO store: migrate keeps switch, drops anything else, is idempotent, keeps unknown fields; no SCHEMA bump',
  () => {
    assert.equal(SCHEMA, 2);
    const base = JSON.parse(makeStore().exportJSON());
    const withTap = (v) => ({ ...base, settings: { ...base.settings, songTapAction: v, futureThing: { a: 1 } } });
    const once = migrate(withTap('switch'));
    assert.equal(once.settings.songTapAction, 'switch');
    assert.deepEqual(once.settings.futureThing, { a: 1 }, 'an unknown setting is kept');
    const twice = migrate(JSON.parse(JSON.stringify(once)));
    assert.deepEqual(twice, once, 'idempotent');
    for (const bad of ['cue', 'jump', 7, null, true]) {
      const m = migrate(withTap(bad));
      assert.equal('songTapAction' in m.settings, false, `${JSON.stringify(bad)} → absent`);
      assert.deepEqual(migrate(JSON.parse(JSON.stringify(m))), m, 'idempotent');
    }
    const none = migrate(base);
    assert.equal('songTapAction' in none.settings, false, 'migrate never fills it in');
    // a backup carries it (a library setting, like programChangeAction) and a replace-import keeps it
    const a = makeStore();
    a.set('settings.songTapAction', 'switch');
    const json = a.exportJSON();
    assert.equal(JSON.parse(json).settings.songTapAction, 'switch');
    const b = makeStore();
    assert.equal(b.importJSON(json, { replace: true }).ok, true);
    assert.equal(b.get().settings.songTapAction, 'switch');
    // separate from Program Change: neither writes the other
    assert.equal(programChangeOf(a.get().settings).action, 'cue');
    a.set('settings.programChange', true);
    assert.equal(a.get().settings.programChangeAction, 'cue');
    assert.equal(a.get().settings.songTapAction, 'switch');
  });

// ---------------------------------------------------------------------------------------------- controller
/** fakeEngine + a decoded-sample cache (as in cue-go.test.mjs); pin:'none' preloads stay open until resolved. */
function cachedEngine() {
  const e = fakeEngine();
  const loaded = new Set();
  const samplers = new Map();
  e.cache = { entries: new Map(), failed: new Set(), has: (u) => loaded.has(u) };
  e.registry = { samplers };
  e.preloads = [];
  e.preload = (patches, opts = {}) => {
    e.calls.push(['preload', patches, opts]);
    const urls = [];
    for (const p of patches) {
      for (const s of p.slots) {
        if (!s || s.instrument.type !== 'sampler') continue;
        if (!samplers.has(s.instrument.id)) samplers.set(s.instrument.id, sampleDef(s.instrument.id));
        for (const smp of samplers.get(s.instrument.id).layers[0].samples) urls.push(smp.url);
      }
    }
    if (opts.pin !== 'none') {
      for (const u of urls) loaded.add(u);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => e.preloads.push({ patches, resolve: () => {
      for (const u of urls) loaded.add(u);
      resolve(true);
    } }));
  };
  e.forget = (id) => {
    const def = samplers.get(id) || sampleDef(id);
    samplers.set(id, def);
    for (const smp of def.layers[0].samples) loaded.delete(smp.url);
  };
  return e;
}
const sampleDef = (id) => ({ id, layers: [{ samples: [{ url: `/s/${id}/a.ogg` }, { url: `/s/${id}/b.ogg` }] }] });

async function setup({ tap = null } = {}) {
  const store = makeStore();
  if (tap) store.set('settings.songTapAction', tap);
  const engine = cachedEngine();
  for (const id of store.get().songOrder) {
    for (const s of store.getSong(id).patch.slots) {
      const sid = s && s.instrument.type === 'sampler' ? s.instrument.id : null;
      if (sid) engine.registry.samplers.set(sid, sampleDef(sid));
    }
  }
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const doc = fakeDoc();
  const timers = fakeTimers();
  const ctl = createController({ store, engine, midi, doc, nav: null, win: new EventTarget(), rig: null, timers,
    now: () => 0, locks: null });
  await ctl.start();
  await tick();
  return { engine, store, ctl, midi, doc, timers, ids: store.navIds() };
}
async function at(env, i) {
  assert.equal(await env.ctl.selectSong(env.ids[i], { index: i }), true);
}
const settle = async () => {
  for (let i = 0; i < 4; i++) await tick();
};
const cur = (env) => env.store.currentIndex();
const prepares = (engine) => engine.of('prepare').length;

test('TAPGO cue mode (default): a tap cues, a second tap clears, a key on the cued entry GOes; nothing switches',
  async () => {
    const env = await setup();
    const { ctl, engine, ids } = env;
    await at(env, 2);
    const before = prepares(engine);
    assert.equal(ctl.tapSong(ids[5], { index: 5 }), true);
    assert.deepEqual(ctl.status.cue, { id: ids[5], index: 5 });
    await settle();
    assert.equal(cur(env), 2, 'the playing song stays');
    assert.equal(prepares(engine), before, 'no prepare on a cue');
    assert.equal(ctl.tapSong(ids[5], { index: 5 }), false, 'the cued entry again: un-cued');
    assert.equal(ctl.status.cue, null);
    assert.equal(ctl.tapSong(ids[2], { index: 2 }), false, 'the playing song: no cue');
    assert.equal(ctl.status.cue, null);
    ctl.tapSong(ids[7], { index: 7 });
    assert.equal(await ctl.tapSong(ids[7], { index: 7, key: true }), true, 'S7: Enter on the cued chip is GO');
    assert.equal(cur(env), 7);
    assert.equal(ctl.status.cue, null, 'spent');
    assert.equal(ctl.tapSong('nope', { index: 0 }), false, 'an unknown song: nothing');
    ctl.dispose();
  });

test('TAPGO switch mode: a tap plays the song at once (no cue); a cold song is waited for; a double tap is one switch',
  async () => {
    const env = await setup({ tap: 'switch' });
    const { ctl, engine, store, ids } = env;
    await at(env, 2);
    assert.equal(await ctl.tapSong(ids[6], { index: 6 }), true);
    assert.equal(cur(env), 6, 'switched');
    assert.equal(ctl.status.cue, null, 'no cue is ever left');
    assert.equal(ctl.songState(ids[6], 6).state, 'playing');
    // a cold song: the old one keeps playing until its samples are in, and a second tap is the same request
    engine.forget('ep-rhodes');
    const before = prepares(engine);
    const t1 = ctl.tapSong(ids[5], { index: 5 });
    const t2 = ctl.tapSong(ids[5], { index: 5 });
    assert.equal(t2, t1, 'the same request');
    assert.deepEqual(ctl.status.go, { id: ids[5], index: 5, waiting: true });
    assert.equal(ctl.status.cue, null);
    await tick();
    assert.equal(store.get().settings.currentSongId, ids[6], 'the playing song stays while it loads');
    engine.preloads.shift().resolve();
    assert.equal(await t1, true);
    assert.equal(cur(env), 5);
    assert.equal(prepares(engine), before + 1, 'one switch');
    // the playing song: nothing
    const p = prepares(engine);
    assert.equal(await ctl.tapSong(ids[5], { index: 5 }), false);
    assert.equal(prepares(engine), p, 'no re-prepare of the playing song');
    // a GO waiting for its samples, then a tap back on the playing song: the waiting GO is dropped
    engine.forget('upright-piano');
    const w = ctl.tapSong(ids[13], { index: 13 });
    assert.equal(ctl.status.go.waiting, true);
    assert.equal(await ctl.tapSong(ids[5], { index: 5 }), false);
    assert.equal(ctl.status.go, null, 'dropped');
    engine.preloads.shift().resolve();
    assert.equal(await w, false, 'never switched');
    assert.equal(cur(env), 5);
    ctl.dispose();
  });

test('TAPGO switch mode: turning it on clears a cue; a tap clears a cue set some other way; GO = the next song',
  async () => {
    const env = await setup();
    const { ctl, store, ids } = env;
    await at(env, 2);
    ctl.tapSong(ids[8], { index: 8 });
    assert.deepEqual(ctl.status.cue, { id: ids[8], index: 8 });
    store.set('settings.songTapAction', 'switch');
    await tick(); // the store notifies on a microtask
    assert.equal(ctl.status.cue, null, '"Play it at once" leaves no cue behind');
    assert.deepEqual(ctl.goTarget(), { id: ids[3], index: 3, cued: false }, 'GO: the next song (O-AW-2, none cued)');
    assert.equal(await ctl.go(), true);
    assert.equal(cur(env), 3, 'GO stays usable: the next song');
    // a cue set another way (a learned cueNext, a Program Change on 'cue', a plugin) still works and GO plays it …
    assert.equal(ctl.cueNext(), true);
    assert.deepEqual(ctl.status.cue, { id: ids[4], index: 4 });
    // … and a tap replaces it with the tapped song, played at once
    assert.equal(await ctl.tapSong(ids[10], { index: 10 }), true);
    assert.equal(cur(env), 10);
    assert.equal(ctl.status.cue, null);
    // back to cue: taps cue again
    store.set('settings.songTapAction', null);
    await tick();
    assert.equal(ctl.tapSong(ids[1], { index: 1 }), true);
    await settle();
    assert.equal(cur(env), 10, 'cue mode: nothing switches');
    ctl.dispose();
  });

test('TAPGO switch mode: Next / Prev, a learned nextSong footswitch and Program Change keep their own rules',
  async () => {
    const env = await setup({ tap: 'switch' });
    const { ctl, store, midi, doc, ids } = env;
    await at(env, 4);
    assert.equal(await ctl.nextSong(), true);
    assert.equal(cur(env), 5, 'Next: the next song');
    assert.equal(await ctl.prevSong(), true);
    assert.equal(cur(env), 4, 'Prev: the previous song');
    key(doc, 'keydown', { code: 'ArrowRight' });
    await settle();
    assert.equal(cur(env), 5, '→: next');
    store.set('settings.pressGuard', false); // NEXTSONG (D91): the clock stands still here
    store.setMidiLearn('nextSong', { cc: 81, channel: null });
    midi._inject([0xb0, 81, 127]);
    midi._inject([0xb0, 81, 0]);
    await settle();
    assert.equal(cur(env), 6, 'a learned nextSong footswitch: next');
    // Program Change on 'cue' (what turning it on in 2.0 writes) still cues, whatever a tap does
    store.set('settings.programChange', true);
    assert.equal(store.get().settings.programChangeAction, 'cue');
    midi._inject([0xc0, 9]);
    await settle();
    assert.deepEqual(ctl.status.cue, { id: ids[9], index: 9 }, 'PC cued');
    assert.equal(cur(env), 6);
    // with a cue set that way, Next GOes it (O-AW-2, unchanged)
    assert.equal(await ctl.nextSong(), true);
    assert.equal(cur(env), 9);
    // and PC 'switch' still switches
    store.set('settings.programChangeAction', 'switch');
    midi._inject([0xc0, 1]);
    await settle();
    assert.equal(cur(env), 1);
    assert.equal(store.get().settings.songTapAction, 'switch', 'PC writes never touch the tap choice');
    ctl.dispose();
  });

// ---------------------------------------------------------------------------------------------- skeptic round 1
test('TAPGO T1: switch mode, a cold tap then GO (or Enter) during the wait plays the tapped song, not the next one',
  async () => {
    const env = await setup({ tap: 'switch' });
    const { ctl, engine, doc, ids } = env;
    await at(env, 2);
    engine.forget('ep-rhodes');
    const t = ctl.tapSong(ids[5], { index: 5 });
    assert.deepEqual(ctl.status.go, { id: ids[5], index: 5, waiting: true });
    assert.deepEqual(ctl.goTarget(), { id: ids[5], index: 5, cued: false }, 'GO names the tapped song');
    assert.equal(ctl.go(), t, 'GO during the wait is the same request');
    key(doc, 'keydown', { code: 'Enter' }); // Enter (nothing focused) is GO
    assert.deepEqual(ctl.status.go, { id: ids[5], index: 5, waiting: true }, 'still the tapped song');
    engine.preloads.shift().resolve();
    assert.equal(await t, true);
    await settle();
    assert.equal(cur(env), 5, 'the tapped song plays');
    ctl.dispose();
  });

test('TAPGO T1: switch mode, a cold tap then Next during the wait is the same request; Prev steps back from it',
  async () => {
    const env = await setup({ tap: 'switch' });
    const { ctl, engine, ids } = env;
    await at(env, 2);
    engine.forget('ep-rhodes');
    const t = ctl.tapSong(ids[5], { index: 5 });
    assert.equal(ctl.nextSong(), t, 'Next during the wait is the tapped song');
    engine.preloads.shift().resolve();
    assert.equal(await t, true);
    await settle();
    assert.equal(cur(env), 5, 'Next did not land one past the tapped song');
    // Prev during a tap's wait steps back from the tapped song (ids[13]: Upright, cold), so it lands on 12
    engine.forget('upright-piano');
    const w = ctl.tapSong(ids[13], { index: 13 });
    assert.equal(ctl.status.go.waiting, true);
    const pv = ctl.prevSong();
    assert.notEqual(pv, w, 'Prev is a new request');
    await settle();
    if (engine.preloads.length) engine.preloads.shift().resolve();
    await pv;
    await settle();
    assert.equal(cur(env), 12, 'Prev stepped back from the tapped song');
    ctl.dispose();
  });

test('TAPGO T5: switch mode, a tap on the playing song drops any cue (PC cue, cueNext, a plugin) and nothing else',
  async () => {
    const env = await setup({ tap: 'switch' });
    const { ctl, engine, ids } = env;
    await at(env, 2);
    assert.equal(ctl.cueNext(), true);
    assert.deepEqual(ctl.status.cue, { id: ids[3], index: 3 });
    const p = prepares(engine);
    assert.equal(await ctl.tapSong(ids[2], { index: 2 }), false);
    assert.equal(ctl.status.cue, null, 'the cue is dropped');
    assert.equal(prepares(engine), p, 'no switch');
    assert.equal(cur(env), 2);
    ctl.dispose();
  });
