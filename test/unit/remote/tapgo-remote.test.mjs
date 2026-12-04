// TAPGO skeptic round 1, T2 (native/docs/reviews/tapgo-skeptic.md): the full remote's "Play it at once" tap is two
// acts (cueSong, then go). Against the real remote-host (createRemoteHost: its per-device budget and serial slot) a
// go refused after a cueSong that set a cue must not leave that cue on the Mac (a state "Play it at once" never has),
// and a second tap while one is still on the wire is dropped (the remote's own in-flight guard, as cmd() has for
// Next / Prev), never interleaved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import { ACTIONS } from '../../../app/js/shared/remote-ops.js';
import { createRemoteController } from '../../../app/remote/full/remote-controller.js';

const tick = () => new Promise((r) => setImmediate(r));

/** A frozen clock (remote-host's budget reads it) with manual timers. */
function clock() {
  let t = 1000;
  return {
    now: () => t,
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    advance(ms) {
      t += ms;
    },
  };
}

/**
 * A Mac controller that records calls and keeps the cue the way controller.js does: cueSong sets it (false on the
 * playing song), clearCue drops it, a GO that commits spends it. `goHold` makes go() wait until released.
 */
function macController() {
  const c = new EventTarget();
  c.calls = [];
  c.cue = null;
  c.playing = 'a';
  c.goHold = null;
  for (const n of Object.keys(ACTIONS)) if (!n.includes('.') && n !== 'revert') c[n] = () => true;
  c.cueSong = (id) => {
    c.calls.push(['cueSong', id]);
    if (id === c.playing) {
      c.cue = null;
      return false;
    }
    c.cue = id;
    return true;
  };
  c.clearCue = () => {
    c.calls.push(['clearCue']);
    c.cue = null;
  };
  c.go = () => {
    c.calls.push(['go']);
    const run = () => {
      if (c.cue) c.playing = c.cue;
      c.cue = null;
      return true;
    };
    if (!c.goHold) return run();
    return new Promise((r) => {
      c.release = () => r(run());
    });
  };
  c.scenes = { state: () => ({ id: null, n: null, count: 0 }) };
  c.songState = () => null;
  c.goTarget = () => null;
  c.trial = () => null;
  c.engineSlots = () => 4;
  c.switchPromise = () => null;
  c.onStatus = (cb) => {
    cb({ audio: 'running' });
    return () => {};
  };
  return c;
}

function setup() {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const ck = clock();
  const mac = macController();
  const host = createRemoteHost({ store, controller: mac, now: ck.now, monoNow: ck.now, timers: ck.timers,
    publish: () => {}, reply: () => {}, tierOf: () => 'trusted', macVersion: '2.0.0-test' });
  const dev = { device: 'd1', tier: 'trusted', name: 'iPad', session: 1 };
  let n = 0;
  const sent = [];
  const request = (msg) => {
    sent.push(msg);
    return host.receive(dev, { ...msg, id: `c${++n}` });
  };
  const busy = [];
  const mirror = { get: () => ({ settings: { songTapAction: 'switch' } }) };
  // the clearCue retry's waits move the frozen clock (the budget refills by it)
  const timers = { setTimeout: (fn, ms) => (ck.advance(ms), setImmediate(fn)) };
  const rc = createRemoteController({ request, tier: () => 'trusted', store: mirror, onRefuse: () => {}, timers });
  rc.addEventListener('busy', (e) => busy.push(e.detail));
  return { ck, mac, host, rc, sent, busy };
}

test('TAPGO T2: rapid switch taps against the real remote-host budget never leave a cue on the Mac', async () => {
  const s = setup();
  const songs = ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
  const outcome = [];
  for (const id of songs) {
    await s.rc.tapSong(id, { index: 1 });
    await tick();
    const fns = s.sent.slice(-3).map((m) => m.fn).join('+');
    outcome.push(`${id}:${s.mac.playing === id ? 'switched' : 'not'}:${fns}`);
    assert.equal(s.mac.cue, null, `after the tap on ${id} no cue is left on the Mac (${outcome.join(' | ')})`);
    s.ck.advance(100); // the next tap 100 ms later (the reviewer's cadence)
  }
  // the budget did bite: some taps were refused, and none of them left a cue
  assert.ok(outcome.some((x) => x.includes(':not:')), `the budget refused some taps: ${outcome.join(' | ')}`);
  assert.ok(outcome.some((x) => x.includes(':switched:')));
  assert.ok(s.mac.calls.some((c) => c[0] === 'clearCue'), 'a refused GO was followed by clearCue');
  console.log(`# T2 taps: ${outcome.join(' | ')}`);
});

test('TAPGO T2: the clearCue clean-up stops when the Mac shows another cue (someone else\'s)', async () => {
  const s = setup();
  // the GO is refused; meanwhile the ctl feed shows a cue on another song (a PC cue, another device)
  s.mac.go = () => {
    s.rc.onCtl({ t: 'ctl', seq: 9, status: { cue: { id: 'z', index: 7 }, go: null } });
    throw new Error('refused');
  };
  await s.rc.tapSong('b', { index: 1 });
  assert.equal(s.mac.calls.some((c) => c[0] === 'clearCue'), false, 'not someone else\'s cue');
});

test('TAPGO T2: a second switch tap while the first is still on the wire is dropped (busy), not interleaved',
  async () => {
    const s = setup();
    s.mac.goHold = true; // the tapped song is cold: the Mac's go waits for its samples
    const t1 = s.rc.tapSong('b', { index: 1 });
    for (let i = 0; i < 5 && !s.mac.release; i++) await tick();
    assert.ok(s.mac.release, 'the first tap reached go');
    const before = s.sent.length;
    assert.equal(await s.rc.tapSong('c', { index: 2 }), false, 'the second tap is dropped');
    assert.equal(s.sent.length, before, 'nothing sent for it');
    assert.deepEqual(s.busy.at(-1), { fn: 'tapSong', why: 'in-flight' });
    s.mac.release();
    assert.equal(await t1, true);
    assert.equal(s.mac.playing, 'b');
    assert.equal(s.mac.cue, null);
    // once settled, a tap goes through again
    s.mac.goHold = null;
    s.ck.advance(2000);
    assert.equal(await s.rc.tapSong('c', { index: 2 }), true);
    assert.equal(s.mac.playing, 'c');
  });
