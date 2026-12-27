// SOUNDS (Rig 2.3, plugin API 1.2 `sounds`, D71): the stop rules of the plugins' recordings on the main page
// (plugin-actions.js createSoundHost) and the controller's way to the engine (controller.js pluginSound).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPluginActions, createSoundHost, SOUND_RULES } from '../../../app/js/plugin-actions.js';
import { PLAY_CAPS } from '../../../app/js/shared/plugin-play.js';

function rig(o = {}) {
  let ms = 100000;
  const timers = new Map();
  const c = new EventTarget();
  const calls = [];
  const events = [];
  let note = null;
  let refuse = null;
  c.canPlaySounds = () => o.can !== false;
  c.pluginSound = async (action, a) => {
    calls.push({ action, ...a });
    if (refuse) throw refuse;
    return action === 'set' ? { playing: true } : {};
  };
  c.onPlayerNote = (cb) => {
    note = cb;
    return () => { note = null; };
  };
  const host = createSoundHost({ controller: c, now: () => ms, emit: (...e) => events.push(e),
    timers: { setInterval: (f) => { const k = {}; timers.set(k, f); return k; }, clearInterval: (k) => timers.delete(k) } });
  const from = (id = 'p', under = false, session = 1) => ({ plugin: id, session, under });
  return {
    c, host, calls, events, from, timers,
    after: (sec) => { ms += sec * 1000; [...timers.values()].forEach((f) => f()); },
    play: (id, f = from(), more = {}) => host.handle(f, { op: 'play', id, ref: `${f.plugin}/${id}`, loop: true, gain: 0.8,
      room: 0, fade: 2, offset: 0, ...more }),
    note: () => note?.(60),
    core: (detail) => c.dispatchEvent(new CustomEvent('sound', { detail })),
    refuse: (e) => { refuse = e; },
    take: () => calls.splice(0),
  };
}

test('play, set and stop go to the engine by ref; nothing else of the request does', async () => {
  const r = rig();
  assert.deepEqual(await r.play('rain'), { ok: true, value: null });
  assert.deepEqual(r.take(), [{ action: 'play', ref: 'p/rain', loop: true, gain: 0.8, room: 0, fade: 2, offset: 0 }]);
  const set = (req) => r.host.handle(r.from(), { op: 'set', fade: 1, ...req });
  assert.deepEqual(await set({ id: 'rain', gain: 0.3 }), { ok: true, value: { playing: true } });
  assert.deepEqual(await set({ id: 'sea', gain: 0.3 }), { ok: true, value: { playing: false } });
  assert.equal(r.take().length, 1);
  await r.host.handle(r.from(), { op: 'stop', id: 'rain', fade: 4 });
  assert.deepEqual(r.take(), [{ action: 'stop', ref: 'p/rain', fade: 4 }]);
  await r.host.handle(r.from(), { op: 'stop', fade: 4 });
  assert.deepEqual(r.take(), [], 'nothing left to stop');
  assert.deepEqual(r.events, [], 'its own stop: no event');
});

test('an engine without sounds (the browser’s) answers failed', async () => {
  const r = rig({ can: false });
  const a = await r.play('rain');
  assert.equal(a.error, 'failed');
  assert.deepEqual(r.calls, []);
});

test('the player plays: every sound fades out over 2 s, the plugin hears why, and can’t start again at once', async () => {
  const r = rig();
  await r.play('rain');
  await r.play('sea', r.from('q'));
  r.take();
  r.note();
  assert.deepEqual(r.take(), [{ action: 'stop', owner: 'p', fade: SOUND_RULES.playerFadeSec },
    { action: 'stop', owner: 'q', fade: SOUND_RULES.playerFadeSec }]);
  assert.deepEqual(r.events, [['p', 1, 'sounds.stopped', { reason: 'player' }],
    ['q', 1, 'sounds.stopped', { reason: 'player' }]]);
  r.note();
  assert.equal(r.events.length, 2, 'said once');
  assert.equal((await r.play('rain')).error, 'busy');
  r.after(PLAY_CAPS.quietSec + 0.1);
  assert.equal((await r.play('rain')).ok, true);
});

test('“Keep playing quietly while I play”: half the level until 4 s after the last note, and changes stay ducked', async () => {
  const r = rig();
  const under = r.from('p', true);
  await r.play('rain', under);
  r.take();
  r.note();
  assert.deepEqual(r.take(), [{ action: 'set', ref: 'p/rain', gain: 0.4, fade: SOUND_RULES.duckInSec }]);
  r.note();
  assert.deepEqual(r.take(), [], 'already down');
  await r.host.handle(under, { op: 'set', id: 'rain', gain: 0.6, fade: 1 });
  assert.equal(r.take()[0].gain, 0.3);
  await r.play('sea', under, { gain: 1 });
  assert.equal(r.take()[0].gain, 0.5, 'one started meanwhile too');
  r.after(PLAY_CAPS.underHoldSec - 0.5);
  assert.deepEqual(r.take(), []);
  r.after(1);
  assert.deepEqual(r.take().map((x) => [x.ref, x.gain, x.fade]), [['p/rain', 0.6, SOUND_RULES.duckOutSec],
    ['p/sea', 1, SOUND_RULES.duckOutSec]]);
  assert.equal(r.timers.size, 0);
  assert.deepEqual(r.events, []);
  // turned off while it plays: the next note stops it
  await r.host.handle({ plugin: 'p' }, { op: 'config', under: false });
  r.note();
  assert.deepEqual(r.events, [['p', 1, 'sounds.stopped', { reason: 'player' }]]);
});

test('PANIC, a finished Fade out, an ended one-shot and a lost file: the core’s word, once', async () => {
  const r = rig();
  for (const reason of ['panic', 'fade']) {
    await r.play('rain');
    r.take();
    r.core({ state: 'stopped', reason });
    r.core({ state: 'stopped', reason });
    assert.deepEqual(r.events.splice(0), [['p', 1, 'sounds.stopped', { reason }]]);
    assert.deepEqual(r.take(), [], 'the core stopped them itself');
  }
  await r.play('hit');
  await r.play('gone');
  r.core({ state: 'ended', ref: 'p/hit' });
  r.core({ state: 'error', ref: 'p/gone', message: '/a/path/nobody/sees' });
  r.core({ state: 'ended', ref: 'p/hit' });
  assert.deepEqual(r.events.splice(0), [['p', 1, 'sounds.ended', { id: 'hit', reason: 'end' }],
    ['p', 1, 'sounds.ended', { id: 'gone', reason: 'error' }]]);
});

test('the audio restarts: stopped and said; a song switch changes nothing', async () => {
  const r = rig();
  await r.play('rain');
  r.take();
  r.c.dispatchEvent(new CustomEvent('song', { detail: {} }));
  assert.deepEqual([r.take(), r.events], [[], []]);
  r.c.dispatchEvent(new CustomEvent('statechange', { detail: { state: 'restarted' } }));
  assert.deepEqual(r.take(), [{ action: 'stop', owner: 'p', fade: 0 }]);
  assert.equal(r.events[0][3].reason, 'audio');
});

test('the run ends: stopped with no event; a late call of the old run does nothing; a new run starts clean', async () => {
  const r = rig();
  await r.play('rain');
  r.take();
  await r.host.handle({ plugin: 'p', session: 1 }, { op: 'end' });
  assert.deepEqual(r.take(), [{ action: 'stop', owner: 'p', fade: 0 }]);
  assert.deepEqual(r.events, []);
  assert.deepEqual(await r.host.handle(r.from(), { op: 'set', id: 'rain', gain: 1 }), { ok: true, value: { playing: false } });
  await r.play('rain', r.from('p', false, 2));
  r.take();
  await r.host.handle(r.from('p', false, 1), { op: 'stop', fade: 0 });
  assert.deepEqual(r.take(), [], 'session 1 is over');
  assert.deepEqual(r.host.playing, { p: ['rain'] });
});

test('a play the core refuses leaves what played as it was', async () => {
  const r = rig();
  r.refuse(Object.assign(new Error('too many sounds at once'), { code: 'busy' }));
  assert.deepEqual(await r.play('rain'), { ok: false, error: 'busy', message: 'too many sounds at once', was: false });
  assert.deepEqual(r.host.playing, { p: [] });
  r.refuse(null);
  await r.play('rain');
  r.refuse(Object.assign(new Error('x'), { code: 'internal' }));
  const a = await r.play('rain');
  assert.deepEqual([a.error, a.was], ['failed', true]);
  assert.deepEqual(r.host.playing, { p: ['rain'] });
});

test('createPluginActions.sound: made on the first call, never for an end; dispose stops everything', async () => {
  const c = new EventTarget();
  const calls = [];
  Object.assign(c, { canPlaySounds: () => true, onPlayerNote: () => () => {},
    pluginSound: async (action, a) => { calls.push([action, a.ref ?? a.owner]); return {}; } });
  const pa = createPluginActions({ store: {}, controller: c });
  const from = { plugin: 'org.example.p', session: 1 };
  assert.deepEqual(await pa.sound(from, { op: 'end' }), { ok: true, value: null });
  assert.equal((await pa.sound({ plugin: '../x' }, { op: 'play' })).error, 'invalid');
  await pa.sound(from, { op: 'play', id: 'rain', ref: 'org.example.p/rain', gain: 1 });
  pa.dispose();
  assert.deepEqual(calls, [['play', 'org.example.p/rain'], ['stop', 'org.example.p']]);
});

test('PAUSEKEY: the Mac’s pause key: this plugin’s sounds fade and it hears why; the others play on', async () => {
  const r = rig();
  await r.play('rain');
  await r.play('sea', r.from('q'));
  r.take();
  assert.deepEqual(await r.host.handle(r.from(), { op: 'fade', secs: 4 }), { ok: true, value: null });
  assert.deepEqual(r.take(), [{ action: 'stop', owner: 'p', fade: 4 }]);
  assert.deepEqual(r.events, [['p', 1, 'sounds.stopped', { reason: 'fade', key: true }]], 'key: for Swift');
  assert.deepEqual(r.host.playing, { p: [], q: ['sea'] });
  await r.host.handle(r.from(), { op: 'fade', secs: 4 });
  assert.equal(r.events.length, 1, 'nothing plays: nothing to say');
  assert.deepEqual(await r.play('rain'), { ok: true, value: null }, 'it may start again at once');
});
