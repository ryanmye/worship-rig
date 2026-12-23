// SNAPTIME (D98): a snapshot that comes in over bars or seconds, through store → controller → (fake) engine, on a
// clock the test moves: shared/come-in.js, app/js/scene-change.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { migrate } from '../../../app/js/store.js';
import { SCENE_GLIDE_SEC } from '../../../app/js/shared/scenes.js';
import { comeInFrom, comeInSeconds, glideAt } from '../../../app/js/shared/come-in.js';
import { makeStore, fakeEngine, fakeDoc, tick } from './helpers.mjs';

/** Snapshot 0 "Verse" (at once), 1 "Chorus": slot 0 up, slot 1 and the drone come on, more Room, a bigger room. */
async function setup({ comeIn = { bars: 2 }, tempo = 120, click = null } = {}) {
  let t = 100; // s
  const q = new Map();
  let id = 0;
  const timers = {
    setTimeout: (fn, ms) => (q.set(++id, { at: t + ms / 1000, fn }), id), clearTimeout: (i) => q.delete(i),
    setInterval: () => 0, clearInterval: () => {},
  };
  const store = makeStore();
  const engine = fakeEngine();
  engine.maxSlots = 16; // the native core
  engine.ctx = { state: 'running', sampleRate: 48000, resume: async () => {}, get currentTime() { return t; } };
  if (click) engine.clickState = () => ({ running: true, counting: false, bpm: tempo, sig: '4/4', ...click });
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers, quick: timers, now: () => t * 1000 });
  await ctl.start();
  await tick();
  const sid = store.currentSong().id;
  store.set(`songs.${sid}.tempo`, tempo);
  store.set(`songs.${sid}.timeSig`, '4/4');
  store.set(`songs.${sid}.drone.mode`, 'off');
  store.set(`songs.${sid}.patch.slots.0.gain`, 0.4);
  store.set(`songs.${sid}.patch.slots.1.gain`, 0.6);
  store.set(`songs.${sid}.patch.fx.reverb.size`, 0.3);
  store.set(`songs.${sid}.patch.slots.0.sends.reverb`, 0.2);
  await tick();
  const s = ctl.scenes;
  s.save(0, { name: 'Verse' });
  s.adjust('slots.1.muted', true);
  s.save(0, { name: 'Verse' });
  s.adjust('slots.0.gain', 0.8);
  s.adjust('slots.0.sends.reverb', 0.6);
  s.adjust('slots.1.muted', false);
  s.adjust('fx.reverb.size', 0.8);
  s.adjust('drone.mode', 'synth');
  s.save(1, { name: 'Chorus', comeIn });
  s.go(0);
  /** Move the clock; timers run at their times. */
  const run = (sec) => {
    const end = t + sec;
    for (;;) {
      const next = [...q.entries()].filter(([, x]) => x.at <= end + 1e-9).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      q.delete(next[0]);
      t = Math.max(t, next[1].at);
      next[1].fn();
    }
    t = end;
  };
  run(1);
  engine.clear();
  const last = (path) => engine.of('setParam').filter((c) => c[1] === path).at(-1);
  return { store, engine, ctl, midi, s, sid, run, last, now: () => t };
}
const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test('comeInFrom / comeInSeconds: what is kept, bars by tempo and meter, the nearest bar line with the click', () => {
  assert.deepEqual([{ bars: 2 }, { bars: 3 }, { sec: 4 }, { sec: 900 }, { sec: 0 }, null, 'x'].map(comeInFrom),
    [{ bars: 2 }, null, { sec: 4 }, { sec: 60 }, null, null, null]);
  assert.equal(comeInSeconds(null, { tempo: 120 }), 0);
  assert.equal(comeInSeconds({ bars: 2 }, { tempo: 120 }), 4);
  assert.equal(comeInSeconds({ bars: 2 }, { tempo: 120, timeSig: '3/4' }), 3);
  assert.equal(comeInSeconds({ bars: 1 }, { tempo: null }), 2, 'a song that lost its tempo');
  // bar lines at 10, 12, 14 …: pressed a little late or early, it still arrives with the bar
  const grid = (now) => ({ tempo: 120, grid: { now, bar: 10, bpm: 120, sig: '4/4' } });
  near(comeInSeconds({ bars: 2 }, grid(20.1)), 3.9, 1e-9);
  near(comeInSeconds({ bars: 2 }, grid(19.8)), 4.2, 1e-9);
  near(comeInSeconds({ bars: 1 }, grid(20.9)), 1.1, 1e-9);
  near(glideAt({ from: 200, to: 3200, kind: 'log' }, 0.5), 800, 1e-6);
});

test('the song keeps it beside its snapshots (snapIn): absent at once, normalised, migrate idempotent', async () => {
  const { store, s, sid } = await setup();
  assert.deepEqual(store.currentSong().snapIn, [null, { bars: 2 }]);
  assert.equal(store.currentSong().scenes.some((x) => 'comeIn' in x), false, 'nothing new inside a snapshot');
  assert.equal(s.save(1), true, 'Update without a word about it keeps it');
  assert.deepEqual(store.currentSong().snapIn, [null, { bars: 2 }]);
  assert.equal(s.save(1, { comeIn: null }), true);
  assert.equal('snapIn' in store.currentSong(), false, 'at once = absent');
  s.save(1, { comeIn: { sec: 4 } });
  s.remove(0);
  assert.deepEqual(store.currentSong().snapIn, [{ sec: 4 }], 'it goes with its snapshot');
  s.save(1);
  assert.deepEqual(store.currentSong().snapIn, [{ sec: 4 }], 'a new one nobody said it for (Quick, a plugin): at once');
  store.set(`songs.${sid}.scenes`, null);
  s.save(0);
  assert.equal('snapIn' in store.currentSong(), false, 'also where an earlier one had a time');
  assert.equal(store.set(`songs.${sid}.snapIn`, 'x'), false);
  const one = { slots: [{ gain: 0.5 }] };
  const once = migrate({ schema: 2, songs: {
    a: { name: 'A', scenes: [one, one], snapIn: [{ bars: 4 }, { bars: 9 }, { bars: 1 }] },
    b: { name: 'B', snapIn: [{ bars: 1 }] }, c: { name: 'C', scenes: [one] },
  } });
  assert.deepEqual(once.songs.a.snapIn, [{ bars: 4 }]);
  assert.equal('snapIn' in once.songs.b, false);
  assert.equal('snapIn' in once.songs.c, false);
  assert.deepEqual(migrate(once), once);
});

test('at once stays exactly the change of 2.8: 0.5 s, the room without a glide', async () => {
  const { engine, s } = await setup({ comeIn: null });
  s.go(1);
  assert.deepEqual(engine.of('setParam').filter((c) => c[3]), [
    ['setParam', 'slots.0.gain', 0.8, { glide: SCENE_GLIDE_SEC }],
    ['setParam', 'slots.1.gain', 0.6, { glide: SCENE_GLIDE_SEC }]]);
  assert.deepEqual(engine.of('setParam').find((c) => c[1] === 'fx.reverb.size'), ['setParam', 'fx.reverb.size', 0.8]);
  assert.equal('change' in s.state(), false);
});

test('over two bars: levels, room and drone take 4 s, the sends go with them, the faders follow', async () => {
  const { engine, store, s, run, last } = await setup();
  s.go(1);
  for (const [p, v] of [['slots.0.gain', 0.8], ['slots.1.gain', 0.6], ['fx.reverb.size', 0.8]]) {
    assert.deepEqual(last(p), ['setParam', p, v, { glide: 4 }]);
  }
  const on = engine.of('drone.configure').at(-1)[1];
  assert.deepEqual([on.mode, on.gain], ['synth', 0], 'the drone starts from silence');
  assert.equal(last('drone.gain')[3].glide, 4);
  assert.equal(s.state().change.sec, 4);
  run(2);
  near(last('slots.0.sends.reverb')[2], 0.4);
  const seen = s.shown(store.currentSong());
  near(seen.patch.slots[0].gain, 0.6);
  near(seen.patch.slots[1].gain, 0.3);
  assert.equal(s.view(store.currentSong()).patch.slots[0].gain, 0.8, 'view = where it goes');
  run(2.1);
  assert.equal(last('slots.0.sends.reverb')[2], 0.6);
  assert.equal('change' in s.state(), false);
  assert.equal(s.shown(store.currentSong()).patch.slots[0].gain, 0.8);
});

test('with the click it ends on a bar line; a new tempo keeps its bars', async () => {
  const { store, s, sid, run, last } = await setup({ click: { bar: 90.7 } }); // bars 2 s long, the clock at 101
  s.go(1);
  near(last('slots.0.gain')[3].glide, 3.7, 1e-6);
  run(1.7);
  store.set(`songs.${sid}.tempo`, 60);
  await tick();
  near(last('slots.0.gain')[3].glide, 4, 1e-6);
  run(2);
  assert.ok(s.state().change);
  run(2.1);
  assert.equal('change' in s.state(), false);
});

test('another snapshot goes on from where things are; a drone on its way out goes off at the end', async () => {
  const { engine, store, s, sid, run, last } = await setup();
  store.set(`songs.${sid}.snapIn`, [{ bars: 1 }, { bars: 2 }]);
  s.go(1);
  run(2);
  engine.clear();
  s.go(0);
  assert.deepEqual(last('slots.0.gain'), ['setParam', 'slots.0.gain', 0.4, { glide: 2 }]);
  assert.deepEqual(last('drone.gain'), ['setParam', 'drone.gain', 0, { glide: 2 }]);
  assert.equal(engine.of('drone.configure').length, 0, 'it is still on');
  run(0.05);
  near(last('slots.0.sends.reverb')[2], 0.4, 0.02);
  near(s.shown(store.currentSong()).patch.slots[0].gain, 0.6, 0.02);
  run(2);
  const off = engine.of('drone.configure').at(-1)[1];
  assert.deepEqual([off.mode, off.gain], ['off', 0]);
});

test('pressed again: there in 0.5 s; so does PANIC; a press delivered twice is one', async () => {
  for (const act of [(s) => s.go(1), (_s, ctl) => ctl.panic()]) {
    const { ctl, s, run, last } = await setup();
    s.go(1);
    s.go(1);
    assert.equal(last('slots.0.gain')[3].glide, 4, 'the same press');
    run(1);
    act(s, ctl);
    assert.deepEqual(last('slots.0.gain'), ['setParam', 'slots.0.gain', 0.8, { glide: 0.5 }]);
    assert.deepEqual(last('fx.reverb.size'), ['setParam', 'fx.reverb.size', 0.8, { glide: 0.5 }]);
    assert.equal('change' in s.state(), false);
    run(0.6);
    assert.equal(last('slots.0.sends.reverb')[2], 0.6);
  }
});

test('a hand on a fader keeps it; the rest goes on, also when it is completed', async () => {
  const { engine, store, s, run, last } = await setup();
  s.go(1);
  run(1);
  engine.clear();
  s.adjust('slots.0.gain', 0.5);
  s.adjust('slots.0.sends.reverb', 0.6); // where the change was going: it is there now
  assert.deepEqual(engine.of('setParam'),
    [['setParam', 'slots.0.gain', 0.5], ['setParam', 'slots.0.sends.reverb', 0.6]]);
  run(1);
  assert.equal(engine.of('setParam').some((c) => c[1] === 'slots.0.sends.reverb' && c[2] !== 0.6), false);
  s.go(1);
  assert.equal(last('slots.0.gain')[2], 0.5);
  assert.equal(last('slots.1.gain')[3].glide, 0.5);
  run(1);
  assert.equal(s.shown(store.currentSong()).patch.slots[0].gain, 0.5);
});

test('another song, and Revert, end it', async () => {
  const { engine, store, ctl, s, run, last } = await setup();
  s.go(1);
  run(1);
  ctl.revertSong();
  assert.equal(last('slots.0.gain')[3].glide, SCENE_GLIDE_SEC);
  run(1);
  s.go(1);
  run(1);
  const other = store.navIds().find((x) => x !== store.currentSong().id);
  await ctl.selectSong(other);
  engine.clear();
  run(6);
  assert.deepEqual(engine.of('setParam'), []);
  assert.equal(engine.of('drone.configure').length, 0);
});

// 2.9: the three lanes together (D97 a plugin that hears the player, D98 this, D99 half pedal)
test('a snapshot comes in while the pedal is half way and a plugin listens; PANIC ends all three, in order', async () => {
  const { engine, ctl, midi, s, store, run, last } = await setup();
  engine.pedalDepths = true;
  engine.pedalDepth = (v) => engine.calls.push(['pedalDepth', v]);
  store.set('settings.midiInputId', 'all');
  const heard = [];
  ctl.onPlayerKeys((e) => heard.push(e.type === 'pedal' ? `pedal ${e.down}` : e.type));
  s.go(1);
  run(1);
  const before = s.state().change.left;
  midi._inject([0x90, 60, 80], 0, 'a');
  midi._inject([0xb0, 64, 50], 0, 'a'); // half way: no pedal for the plugin, a place for the piano
  midi._inject([0xb0, 64, 90], 0, 'a');
  midi._inject([0xb0, 64, 45], 0, 'a');
  assert.deepEqual(engine.of('pedalDepth').map((c) => Math.round(c[1] * 127)), [50, 90, 45]);
  assert.deepEqual(heard, ['on', 'pedal true', 'pedal false']);
  assert.equal(s.state().change.left, before, 'playing stops no change');
  engine.clear();
  ctl.panic();
  assert.equal(engine.calls[0][0], 'allNotesOff');
  assert.deepEqual(heard.slice(3), ['reset']);
  assert.equal(last('slots.0.gain')[3].glide, SCENE_GLIDE_SEC);
  run(0.6);
  assert.equal(last('slots.0.sends.reverb')[2], 0.6);
  assert.equal(engine.of('pedalDepth').length, 0, 'the core has forgotten the foot by itself (allNotesOff)');
});
