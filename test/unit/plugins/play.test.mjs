// PLAYNOTES (Rig 2.2, plugin API 1.1 `play`): Rig's caps on a plugin's notes (app/js/shared/plugin-play.js), the
// play host on the main page (plugin-actions.js createPlayHost: scheduling with engine times, every stop rule), and
// the controller's plugin note path (controller.js pluginNote / onPlayerNote) against a recording engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAY_CAPS, checkEvents, checkLevel, createPlayScheduler } from '../../../app/js/shared/plugin-play.js';
import { createPlayHost, createPluginActions } from '../../../app/js/plugin-actions.js';

const ev = (at, note = 60, vel = 60, dur = 1) => ({ at, note, vel, dur });

// ---- checkEvents (the static checks; Swift's RigPluginPlayPolicy has the same)

test('checkEvents: shape and ranges', () => {
  assert.equal(checkEvents([ev(0)]).ok, true);
  const bad = (events, code = 'invalid') => {
    const r = checkEvents(events);
    assert.equal(r.ok, false, JSON.stringify(events));
    assert.equal(r.code, code);
  };
  bad([]);
  bad('x');
  bad([{ ...ev(0), extra: 1 }]);
  bad([ev(-0.1)]);
  bad([ev(0, 20)]);
  bad([ev(0, 109)]);
  bad([ev(0, 60.5)]);
  bad([ev(0, 60, 0)]);
  bad([ev(0, 60, PLAY_CAPS.velMax + 1)]); // the velocity ceiling
  bad([ev(0, 60, 60, 0.01)]);
  bad([ev(0, 60, 60, PLAY_CAPS.durMax + 1)]);
  bad([ev(0, 60, 60, Infinity)]);
  bad(Array.from({ length: PLAY_CAPS.eventsPerCall + 1 }, (_, i) => ev(i)), 'too-large');
  assert.equal(checkEvents(Array.from({ length: PLAY_CAPS.eventsPerCall }, (_, i) => ev(i))).ok, true);
  // place (12-21): one of the song's places, 0..15
  assert.deepEqual(checkEvents([{ ...ev(0), place: 0 }, { ...ev(1), place: 15 }]).events.map((e) => e.place), [0, 15]);
  assert.equal('place' in checkEvents([ev(0)]).events[0], false);
  for (const place of [-1, 16, 1.5, '1', null]) bad([{ ...ev(0), place }]);
  // ATTACK (2.4, API 1.3): the note's own fade-in, 0..8 s
  assert.deepEqual(checkEvents([{ ...ev(0), fade: 0 }, { ...ev(1), fade: 8, place: 2 }]).events,
    [{ ...ev(0), fade: 0 }, { ...ev(1), fade: 8, place: 2 }]);
  assert.equal('fade' in checkEvents([ev(0)]).events[0], false);
  for (const fade of [-0.1, 8.01, NaN, '1', null]) bad([{ ...ev(0), fade }]);
});

test('ATTACK: the scheduler hands a note its fade on the note-on only, also when it is struck again', () => {
  const s = createPlayScheduler();
  s.add([{ ...ev(0, 60, 60, 2), fade: 4 }, ev(1, 60, 60, 2), { ...ev(1, 62), place: 3, fade: 0 }], 0);
  assert.deepEqual(s.due(1).map((o) => [o.op, o.note, o.fade]),
    [['on', 60, 4], ['off', 60, undefined], ['on', 60, undefined], ['on', 62, 0]]);
});

// ---- the scheduler's caps

test('scheduler: lookahead and lateness', () => {
  const s = createPlayScheduler();
  assert.equal(s.add([ev(PLAY_CAPS.aheadSec)], 0).ok, true);
  const far = s.add([ev(PLAY_CAPS.aheadSec + 0.01)], 0);
  assert.deepEqual([far.ok, far.code], [false, 'invalid']);
  const late = s.add([ev(3)], 5);
  assert.deepEqual([late.ok, late.code], [false, 'invalid']);
  assert.equal(s.add([ev(4.5)], 5).ok, true, 'a little late plays at once');
});

test('scheduler: note-on density, counted in session time, all or nothing', () => {
  const s = createPlayScheduler();
  const twelve = Array.from({ length: 12 }, (_, i) => ev(i / 12, 40 + i, 60, 0.05));
  assert.equal(s.add(twelve, 0).ok, true);
  const one = s.add([ev(0.95, 70, 60, 0.05)], 0);
  assert.deepEqual([one.ok, one.code], [false, 'rate-limited'], 'a 13th note-on in one second');
  assert.equal(s.add([ev(1.0, 70, 60, 0.05)], 0).ok, true, 'the next second has room');
  // a refused call queues nothing
  const before = s.pending;
  assert.equal(s.add([ev(5, 60, 60, 0.05), ...Array.from({ length: 13 }, (_, i) => ev(6 + i / 100, 60, 60, 0.05))],
    0).ok, false);
  assert.equal(s.pending, before);
});

test('scheduler: at most maxSounding notes at once', () => {
  const s = createPlayScheduler();
  const chord = (t) => Array.from({ length: 8 }, (_, i) => ev(t + i * 0.2, 48 + i, 50, 30));
  assert.equal(s.add(chord(0), 0).ok, true);
  assert.equal(s.add(chord(2), 0).ok, true); // 16 sounding from 3.4 s
  const r = s.add([ev(5, 90, 50, 1)], 0);
  assert.deepEqual([r.ok, r.code], [false, 'rate-limited']);
  assert.equal(s.add([ev(31, 90, 50, 1)], 0).ok, false, 'over 10 s ahead');
});

test('scheduler: notes waiting are bounded', () => {
  const caps = { ...PLAY_CAPS, pendingMax: 5 };
  const s = createPlayScheduler(caps);
  assert.equal(s.add([0, 1, 2, 3, 4].map((t) => ev(t, 60, 60, 0.1)), 0).ok, true);
  const r = s.add([ev(6, 60, 60, 0.1)], 0);
  assert.deepEqual([r.ok, r.code], [false, 'rate-limited']);
});

test('scheduler: due() hands out note-ons and note-offs in order; a pitch already held is struck again', () => {
  const s = createPlayScheduler();
  s.add([ev(0, 60, 50, 2), ev(1, 60, 70, 0.5), ev(0.5, 64, 50, 1)], 0);
  assert.deepEqual(s.due(0.1), [{ op: 'on', note: 60, vel: 50, at: 0 }]);
  assert.deepEqual(s.due(1.2), [
    { op: 'on', note: 64, vel: 50, at: 0.5 },
    { op: 'off', note: 60, at: 1 }, { op: 'on', note: 60, vel: 70, at: 1 },
  ]);
  // 64 ends at 1.5; the second 60 ends at 1.5 but the first holds it until 2
  assert.deepEqual(s.due(1.6), [{ op: 'off', note: 64, at: 1.5 }]);
  assert.deepEqual(s.due(2.1), [{ op: 'off', note: 60, at: 2 }]);
  assert.equal(s.sounding, 0);
  assert.equal(s.nextAt, null);
});

test('scheduler: a pitch is counted per place (12-21): strikes and releases stay on their own place', () => {
  const s = createPlayScheduler();
  const at = (e, place) => ({ ...e, place });
  s.add([at(ev(0, 60, 50, 2), 0), at(ev(0.5, 60, 50, 1), 2), ev(1, 60, 40, 0.5), at(ev(1, 60, 70, 0.5), 0)], 0);
  assert.deepEqual(s.due(1.2), [
    { op: 'on', place: 0, note: 60, vel: 50, at: 0 },
    { op: 'on', place: 2, note: 60, vel: 50, at: 0.5 },
    { op: 'on', note: 60, vel: 40, at: 1 }, // the untargeted 60 is its own note: no re-strike of place 0
    { op: 'off', place: 0, note: 60, at: 1 }, { op: 'on', place: 0, note: 60, vel: 70, at: 1 }, // place 0 again
  ]);
  assert.equal(s.sounding, 3);
  assert.deepEqual(s.due(1.6), [{ op: 'off', place: 2, note: 60, at: 1.5 }, { op: 'off', note: 60, at: 1.5 }]);
  assert.deepEqual(s.releaseAll(1.7), [{ op: 'off', place: 0, note: 60, at: 1.7 }]);
  s.add([at(ev(2, 62), 3), ev(2, 61)], 2);
  s.due(2.1);
  assert.deepEqual(s.forget(1.9), [{ op: 'off', note: 61, at: 2 }, { op: 'off', place: 3, note: 62, at: 2 }]);
  // the caps count every note, aimed or not: 16 at once across places
  const t = createPlayScheduler();
  const many = Array.from({ length: PLAY_CAPS.maxSounding }, (_, i) => at(ev(i * 0.15, 40 + i, 50, 5), i % 4));
  assert.equal(t.add(many, 0).ok, true);
  const more = t.add([at(ev(2.5, 90, 50, 1), 5)], 0);
  assert.equal(more.code, 'rate-limited');
  assert.match(more.message, /at once/);
});

test('scheduler: releaseAll releases every pitch, never before its own note-on; forget returns the queued ones', () => {
  const s = createPlayScheduler();
  s.add([ev(0, 60), ev(0.1, 62), ev(3, 64)], 0);
  s.due(0.12); // 60 and 62 handed out (62's note-on is 0.1)
  assert.deepEqual(s.releaseAll(0.05), [{ op: 'off', note: 60, at: 0.05 }, { op: 'off', note: 62, at: 0.1 }]);
  assert.equal(s.pending, 0);
  assert.equal(s.size, 0);
  s.add([ev(1, 60), ev(1.1, 62)], 1);
  s.due(1.12);
  assert.deepEqual(s.forget(1.05), [{ op: 'off', note: 62, at: 1.1 }]);
  assert.equal(s.size, 0);
});

test('scheduler: hours of steady use keep its state bounded', () => {
  const s = createPlayScheduler();
  let t = 0;
  let most = 0;
  for (let i = 0; i < 4 * 3600; i++) { // a note a second for four hours, queued 5 s ahead
    assert.equal(s.add([ev(t + 5, 48 + (i % 24), 50, 3)], t).ok, true);
    s.due(t + 0.12);
    most = Math.max(most, s.size);
    t += 1;
  }
  assert.ok(most < 40, `state ${most}`);
});

// ---- the play host (fake controller, fake clock and timers)

function world({ under = false, aim = false, level = false } = {}) {
  const calls = [];
  const levels = [];
  const all = [];
  const listeners = new Map();
  const playerCbs = new Set();
  let ms = 1000;
  const intervals = new Map();
  let nextId = 1;
  const controller = {
    pluginNote: (id, on, note, vel, o) => calls.push({ id, on, note, vel, when: o.when, force: !!o.force,
      ...(o.place === undefined ? {} : { place: o.place }) }),
    canAimPlaces: () => aim,
    canLevelPlugins: () => level,
    pluginLevel: (l) => levels.push(l) > 0,
    onPlayerNote: (cb) => {
      playerCbs.add(cb);
      return () => playerCbs.delete(cb);
    },
    addEventListener: (t, fn) => listeners.set(t, [...(listeners.get(t) || []), fn]),
    removeEventListener: (t, fn) => listeners.set(t, (listeners.get(t) || []).filter((f) => f !== fn)),
  };
  const engine = { ctx: { get currentTime() { return 100 + ms / 1000; } } };
  const events = [];
  const host = createPlayHost({
    controller, engine, now: () => ms,
    timers: { setInterval: (f) => { intervals.set(nextId, f); return nextId++; }, clearInterval: (i) => intervals.delete(i) },
    emit: (id, session, name, data) => events.push({ id, session, name, data }),
    emitAll: (reason, except) => all.push([reason, except]),
  });
  const from = { plugin: 'com.example.ambient', session: 7, under };
  return {
    calls, levels, all, events, host, from, intervals,
    advance(sec) {
      const end = ms + sec * 1000;
      while (ms < end) {
        ms = Math.min(end, ms + 40);
        for (const f of [...intervals.values()]) f();
      }
    },
    player(note = 60) {
      for (const cb of [...playerCbs]) cb(note);
    },
    fire(type, detail) {
      for (const f of listeners.get(type) || []) f({ detail });
    },
  };
}

test('host: notes go to the controller just before they are due, with engine times', () => {
  const w = world();
  assert.deepEqual(w.host.handle(w.from, { op: 'start' }), { ok: true, value: { now: 0, places: false, level: false } });
  const r = w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 1), ev(2, 64, 50, 1)] });
  assert.equal(r.ok, true);
  assert.equal(w.calls.length, 1, 'only the first is due within the lookahead');
  assert.equal(w.calls[0].on, true);
  assert.ok(Math.abs(w.calls[0].when - 101) < 1e-9, `when ${w.calls[0].when}`);
  w.advance(1.95);
  assert.equal(w.calls.length, 3); // 60 off at 1, 64 on at 2 (sent ~0.12 s ahead)
  const on64 = w.calls[2];
  assert.equal(on64.note, 64);
  assert.ok(Math.abs(on64.when - 103) < 0.05, `when ${on64.when}`);
  assert.equal(w.intervals.size, 1);
});

test('host: place goes to the controller with each note; play.start says whether places can be aimed', () => {
  const w = world({ aim: true });
  assert.deepEqual(w.host.handle(w.from, { op: 'start' }), { ok: true, value: { now: 0, places: true, level: false } });
  w.host.handle(w.from, { op: 'notes', events: [{ ...ev(0, 60, 50, 0.5), place: 2 }, ev(0, 64, 50, 0.5)] });
  w.advance(0.6);
  assert.deepEqual(w.calls.map((c) => [c.on, c.note, c.place]), [[true, 60, 2], [true, 64, undefined],
    [false, 60, 2], [false, 64, undefined]]);
  w.host.handle(w.from, { op: 'notes', events: [{ ...ev(1, 67, 50, 5), place: 1 }] });
  w.advance(0.5);
  w.fire('song', {}); // a song switch releases on the place it played
  assert.deepEqual(w.calls.slice(-2).map((c) => [c.on, c.note, c.place]), [[true, 67, 1], [false, 67, 1]]);
});

test('host: an open session with nothing to play stays open for as long as it likes (no idle close)', () => {
  const w = world({ under: true });
  w.host.handle(w.from, { op: 'start' });
  w.player(); // the player played: under "keep playing" the session goes on, quietly
  w.advance(30 * 60); // half an hour with no notes at all
  assert.ok(w.host.session, 'still open');
  assert.deepEqual(w.events.map((e) => e.name), ['play.player', 'play.player'], 'started and stopped playing');
  const r = w.host.handle(w.from, { op: 'notes', events: [ev(1800.5, 60, 50, 1)] });
  assert.equal(r.ok, true, JSON.stringify(r));
  w.advance(1);
  assert.equal(w.calls.filter((c) => c.on).length, 1);
});

test('host: with "keep playing" on, play.start is allowed while the player plays (notes capped instead)', () => {
  const w = world({ under: true });
  w.player();
  assert.equal(w.host.handle(w.from, { op: 'start' }).ok, true, 'no 2 s quiet rule under keep-playing');
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 90, 0.5)] });
  assert.equal(w.calls[0].vel, PLAY_CAPS.underVelMax);
});

test('host: a song switch drops the queued notes too (the plugin refills)', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 3), ev(2, 62, 50, 1), ev(4, 64, 50, 1)] });
  w.advance(0.5);
  w.fire('song', {});
  assert.equal(w.host.session.pending, 0);
  assert.equal(w.host.session.sounding, 0);
  w.advance(5);
  assert.deepEqual(w.calls.filter((c) => c.on).map((c) => c.note), [60], '62 and 64 never play');
  assert.equal(w.host.handle(w.from, { op: 'notes', events: [ev(5.6, 65, 50, 1)] }).ok, true, 'refill');
});

test('host: the player playing stops the session and releases every note it started', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 10), ev(0, 67, 50, 10), ev(5, 72, 50, 1)] });
  w.advance(0.5);
  w.player(48);
  const offs = w.calls.filter((c) => !c.on).map((c) => c.note).sort();
  assert.deepEqual(offs, [60, 67]);
  assert.deepEqual(w.events.at(-1), { id: w.from.plugin, session: 7, name: 'play.stopped', data: { reason: 'player' } });
  assert.equal(w.host.session, null);
  assert.equal(w.intervals.size, 0);
  // play.start waits for the player to rest
  assert.equal(w.host.handle(w.from, { op: 'start' }).error, 'busy');
  w.advance(6);
  assert.equal(w.calls.filter((c) => c.note === 72).length, 0, 'nothing queued plays after the stop');
  assert.equal(w.host.handle(w.from, { op: 'notes', events: [ev(7)] }).error, 'stopped');
  assert.equal(w.host.handle(w.from, { op: 'start' }).ok, true);
});

test('host: "keep playing quietly while I play" ducks instead of stopping', () => {
  const w = world({ under: true });
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(1, 60, 90, 0.5), ev(8, 62, 90, 0.5)] });
  w.advance(0.5);
  w.player();
  assert.deepEqual(w.events.at(-1).name, 'play.player');
  w.advance(1);
  assert.equal(w.calls.find((c) => c.on && c.note === 60).vel, PLAY_CAPS.underVelMax);
  w.advance(PLAY_CAPS.underHoldSec + 3);
  assert.deepEqual(w.events.at(-1).data, { playing: false });
  assert.equal(w.calls.find((c) => c.on && c.note === 62).vel, 90);
  assert.notEqual(w.host.session, null);
});

test('host: PANIC forgets every note, with a forced note-off for a note-on already queued', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 5), ev(0.1, 64, 50, 5)] });
  assert.equal(w.calls.length, 2); // both inside the lookahead
  w.fire('action', { type: 'panic' });
  const offs = w.calls.slice(2);
  assert.deepEqual(offs.map((c) => [c.note, c.force]), [[64, true]]);
  assert.ok(Math.abs(offs[0].when - 101.1) < 1e-9);
  assert.equal(w.events.at(-1).data.reason, 'panic');
  assert.equal(w.host.session, null);
});

test('host: Fade out ends the session: nothing new plays (the next note-on would bring the master back up)', () => {
  const w = world({ under: true });
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 9), ev(2, 64, 50, 1), ev(4, 67, 50, 1)] });
  w.advance(1);
  w.fire('action', { type: 'fadeOutAll', seconds: 6 });
  assert.deepEqual(w.events.at(-1).data, { reason: 'fade' });
  assert.equal(w.host.handle(w.from, { op: 'notes', events: [ev(3, 72, 50, 1)] }).error, 'stopped');
  assert.equal(w.host.handle({ ...w.from, session: 99 }, { op: 'start' }).error, 'busy', 'not while it fades');
  w.advance(5);
  assert.deepEqual(w.calls.map((c) => [c.on, c.note]), [[true, 60]], 'no new note; the held one fades with the master');
  w.advance(1.2);
  assert.deepEqual(w.calls.slice(1).map((c) => [c.on, c.note]), [[false, 60]], 'released when the fade is over');
  assert.equal(w.host.session, null);
  assert.equal(w.events.filter((e) => e.name === 'play.stopped').length, 1, 'told once');
  assert.equal(w.host.handle({ ...w.from, session: 99 }, { op: 'start' }).ok, true, 'and it may start again');
});

test('host: the player’s note during a Fade out releases the plugin’s notes at once and lifts the wait', () => {
  const w = world({ under: true });
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 9)] });
  w.advance(1);
  w.fire('action', { type: 'fadeOutAll', seconds: 6 });
  w.player(72);
  assert.deepEqual(w.calls.at(-1).note, 60);
  assert.equal(w.calls.at(-1).on, false);
  assert.equal(w.host.session, null);
  assert.equal(w.host.handle({ ...w.from, session: 99, under: true }, { op: 'start' }).ok, true);
});

test('host: an audio restart ends the session; a song switch releases and goes on', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 5)] });
  w.fire('song', { id: 's2' });
  assert.equal(w.calls.at(-1).on, false);
  assert.deepEqual(w.events.at(-1), { id: w.from.plugin, session: 7, name: 'play.released', data: { reason: 'song' } });
  assert.notEqual(w.host.session, null);
  w.fire('statechange', { state: 'restarted' });
  assert.equal(w.events.at(-1).data.reason, 'audio');
  assert.equal(w.host.session, null);
});

test('host: Swift ending the run (stop, pause, crash, remove…) releases quietly; one plugin plays at a time', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 5)] });
  const other = { plugin: 'com.example.other', session: 9 };
  assert.equal(w.host.handle(other, { op: 'start' }).error, 'busy');
  const n = w.events.length;
  w.host.handle(w.from, { op: 'end' });
  assert.equal(w.calls.at(-1).on, false);
  assert.equal(w.events.length, n, 'no event to a plugin that is going');
  assert.equal(w.host.handle(other, { op: 'start' }).ok, true);
  // a new run of the same plugin (another session) never reaches the old one's queue
  assert.equal(w.host.handle({ ...other, session: 10 }, { op: 'notes', events: [ev(1)] }).error, 'stopped');
});

test('checkLevel: {place?, level, secs, cut?} in range', () => {
  assert.deepEqual(checkLevel({ op: 'level', level: 0, secs: 0.05 }), { ok: true, value: { level: 0, secs: 0.05 } });
  const all = { place: 15, level: 1.5, secs: 60, cut: 1000 };
  assert.deepEqual(checkLevel(all).value, all);
  for (const [k, vs] of Object.entries({ level: [-0.1, 1.51, '1', null, undefined, NaN], secs: [0.04, 60.1, undefined, null],
    place: [-1, 16, 1.5, null, '1'], cut: [999, 20001, null, '2000'] })) {
    for (const v of vs) assert.equal(checkLevel({ ...all, [k]: v }).code, 'invalid', `${k} ${v}`);
  }
});

test('host: play.level moves the session’s own notes, and goes back to 1 however the session ends', () => {
  const ways = {
    stop: (w) => w.host.handle(w.from, { op: 'stop' }),
    'Swift’s end': (w) => w.host.handle(w.from, { op: 'end' }),
    'the player': (w) => w.player(),
    panic: (w) => w.fire('action', { type: 'panic' }),
    restart: (w) => w.fire('statechange', { state: 'restarted' }),
    song: (w) => w.fire('song', {}),
    'the end of a Fade out': (w) => {
      w.fire('action', { type: 'fadeOutAll', seconds: 3 });
      assert.equal(w.levels.length, 1, 'not during the fade: its notes would swell');
      w.advance(3.1);
    },
  };
  for (const [name, way] of Object.entries(ways)) {
    const w = world({ level: true });
    assert.equal(w.host.handle(w.from, { op: 'level', level: 0.5, secs: 1 }).error, 'stopped', 'no session yet');
    assert.equal(w.host.handle(w.from, { op: 'start' }).value.level, true);
    assert.deepEqual(w.host.handle(w.from, { op: 'level', level: 0.4, secs: 20, place: 1, cut: 3000 }),
      { ok: true, value: { level: 0.4 } });
    assert.equal(w.host.handle(w.from, { op: 'level', level: 2, secs: 1 }).error, 'invalid');
    way(w);
    assert.deepEqual(w.levels, [{ level: 0.4, secs: 20, place: 1, cut: 3000 }, null], name);
  }
  const quiet = world({ level: true }); // a session that never moved it sends nothing
  quiet.host.handle(quiet.from, { op: 'start' });
  quiet.host.handle(quiet.from, { op: 'stop' });
  assert.deepEqual(quiet.levels, []);
  const web = world();
  web.host.handle(web.from, { op: 'start' });
  assert.equal(web.host.handle(web.from, { op: 'level', level: 0.5, secs: 1 }).error, 'failed');
  assert.deepEqual(web.levels, []);
});

test('host: PANIC and Fade out are told to every plugin that has played, the open session by its own event', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  w.fire('action', { type: 'panic' });
  assert.deepEqual(w.all, [['panic', w.from.plugin]]);
  assert.equal(w.events.filter((e) => e.name === 'play.stopped').length, 1);
  // it waits for the player now: no session, and it hears the next ones too
  w.fire('action', { type: 'panic' });
  w.fire('action', { type: 'fadeOutAll', seconds: 2 });
  assert.deepEqual(w.all.slice(1), [['panic', null], ['fade', null]]);
  w.fire('action', { type: 'swell' });
  w.fire('song', {});
  w.player();
  assert.equal(w.all.length, 3, 'nothing else');
});

test('host: the caps hold through the host (refused whole)', () => {
  const w = world();
  w.host.handle(w.from, { op: 'start' });
  assert.equal(w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 127)] }).error, 'invalid');
  const burst = Array.from({ length: 13 }, (_, i) => ev(1 + i * 0.05, 40 + i, 50, 0.1));
  assert.equal(w.host.handle(w.from, { op: 'notes', events: burst }).error, 'rate-limited');
  assert.equal(w.calls.length, 0);
});

test('createPluginActions.play: needs a plugin device; end/config before any play are no-ops', async () => {
  const pa = createPluginActions({ store: {}, controller: {} });
  assert.deepEqual(await pa.play({ plugin: 'NOT AN ID' }, { op: 'start' }), { ok: false, error: 'invalid' });
  assert.deepEqual(await pa.play({ plugin: 'com.example.a', session: 1 }, { op: 'end' }), { ok: true, value: null });
  const r = await pa.play({ plugin: 'com.example.a', session: 1 }, { op: 'start' });
  assert.equal(r.error, 'failed', 'a controller with no pluginNote');
  pa.dispose();
});

test('PAUSEKEY: the Mac’s pause key: this plugin’s notes fade, it hears fade, and it may start again at once', () => {
  const w = world({ level: true });
  w.host.handle(w.from, { op: 'start' });
  w.host.handle(w.from, { op: 'notes', events: [ev(0, 60, 50, 20), ev(5, 64, 50, 1)] });
  w.advance(1);
  assert.deepEqual(w.host.handle({ plugin: 'another', session: 1 }, { op: 'fade', secs: 4 }), { ok: true, value: null });
  assert.equal(w.events.length, 0, 'another plugin’s: nothing');
  w.host.handle(w.from, { op: 'fade', secs: 4 });
  assert.deepEqual(w.events.map((e) => [e.name, e.data]), [['play.stopped', { reason: 'fade', key: true }]], 'key: for Swift');
  assert.deepEqual(w.levels, [{ level: 0, secs: 4 }], 'the level of the plugin’s notes, never the player’s');
  assert.deepEqual(w.calls.map((c) => [c.on, c.note]), [[true, 60], [false, 60]], 'what was still to come doesn’t');
  assert.deepEqual(w.all, [], 'nobody else is told');
  assert.equal(w.host.session, null);
  w.advance(5);
  assert.deepEqual(w.levels.at(-1), null, 'the level is back once it is silent');
  assert.equal(w.intervals.size, 0, 'no timer is left');
  assert.equal(w.host.handle(w.from, { op: 'start' }).ok, true, 'no wait as after Rig’s Fade out');
  w.host.handle(w.from, { op: 'fade', secs: 4 });
  assert.equal(w.host.handle(w.from, { op: 'start' }).ok, true, 'nor while it fades');
  assert.deepEqual(w.levels.at(-1), null);
});
