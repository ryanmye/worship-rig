// TAPGO skeptic rounds 1 and 2 (native/docs/reviews/tapgo-skeptic.md T2, T8, T9, T10, T11): the full remote's
// "Play it at once" tap is two acts (cueSong, then go). Wired as in the app: the real controller (a fake engine with
// a decoded-sample cache, so a song can be cold), the real remote-host (its budget, serial slot and ctl feed) and the
// real remote controller, on one fake clock. The ctl feed reaches the page only when the clock moves (remote-host
// sends it at most every CTL_MIN_MS), so the page sees the Mac's cue / GO late, as a real phone does.
// - T2: a go refused before it ran (the budget) takes the tap's own cue back, so no cue is left on the Mac.
// - T8: a go that times out on the page (the 10 s ack) while the Mac still waits for the samples is left alone: the
//   song plays when they land.
// - T9: a go answered false (a Mac tap, Next, an Edit select replaced it) is left alone: the other change wins.
// - The clean-up's conditions: the tap's own cue, no GO waiting, a trusted device (T11), and an in-flight guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { createRemoteController } from '../../../app/remote/full/remote-controller.js';
import { makeStore, fakeEngine, fakeDoc } from '../../phase1/shell/helpers.mjs';

const tick = () => new Promise((r) => setImmediate(r));

/** One clock for the Mac and the page: timers run when it moves. */
function clock() {
  let t = 1000;
  let n = 0;
  const q = new Map();
  const timers = {
    setTimeout: (fn, ms) => (q.set(++n, { fn, at: t + (ms || 0) }), n),
    clearTimeout: (i) => q.delete(i),
    setInterval: () => 0,
    clearInterval: () => {},
  };
  return {
    now: () => t,
    timers,
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...q.entries()].filter(([, e]) => e.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        q.delete(due[0]);
        t = Math.max(t, due[1].at);
        due[1].fn();
      }
      t = end;
    },
  };
}

/** fakeEngine + a decoded-sample cache (as in tap-go.test.mjs); pin:'none' preloads stay open until resolved. */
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
  /** Resolve the open warm-up of the song whose patch uses `inst`. */
  e.land = (inst) => {
    const i = e.preloads.findIndex((p) => p.patches.some((pt) => pt.slots.some((s) => s && s.instrument.id === inst)));
    assert.ok(i >= 0, `a warm-up of ${inst} is open`);
    e.preloads.splice(i, 1)[0].resolve();
  };
  return e;
}
const sampleDef = (id) => ({ id, layers: [{ samples: [{ url: `/s/${id}/a.ogg` }, { url: `/s/${id}/b.ogg` }] }] });

/**
 * The Mac (store + controller + remote-host) and one trusted page. `hook(msg, ack)` runs after each ack the page
 * gets; `hostTier` is what remote-host's tierOf answers (flip it to refuse an act 'not-trusted' on the Mac side).
 */
async function setup() {
  const ck = clock();
  const store = makeStore();
  store.set('settings.songTapAction', 'switch');
  const engine = cachedEngine();
  for (const id of store.get().songOrder) {
    for (const s of store.getSong(id).patch.slots) {
      const inst = s && s.instrument.type === 'sampler' ? s.instrument.id : null;
      if (inst) engine.registry.samplers.set(inst, sampleDef(inst));
    }
  }
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, doc: fakeDoc(), nav: null, win: new EventTarget(), rig: null,
    timers: ck.timers, now: () => 0, locks: null });
  await ctl.start();
  await tick();
  const env = { ck, store, engine, ctl, ids: store.navIds(), sent: [], busy: [], hostTier: 'trusted',
    pageTier: 'trusted', refuseGo: false, holdGo: false, offlineGo: false, held: null, hook: null, pending: new Map() };
  const feed = [];
  env.host = createRemoteHost({ store, controller: ctl, now: ck.now, monoNow: ck.now, timers: ck.timers,
    publish: (j) => feed.push(JSON.parse(j)), reply: () => {}, tierOf: () => env.hostTier, macVersion: '2.0.0-test',
    // the lag governor's probe runs at once: a clock step between a probe and its task is not main-thread time
    probe: (cb) => cb() });
  const dev = { device: 'd1', tier: 'trusted', name: 'iPad', session: 1 };
  let n = 0;
  /** transport.request: an ack, or {error:'timeout'} when the test fires the page's ack timer (timeout(fn)). */
  const request = (msg) => {
    env.sent.push(msg);
    const id = `c${++n}`;
    // refuseGo: this go is refused 'not-trusted' on the Mac side (a refusal before it runs); nothing else is
    const refuse = msg.fn === 'go' && env.refuseGo;
    if (refuse) env.hostTier = 'control';
    return new Promise((resolve) => {
      env.pending.set(msg.fn, () => resolve({ t: 'ack', id, ok: false, error: 'timeout' }));
      const deliver = () => {
        const got = env.host.receive(dev, { ...msg, id });
        if (refuse) env.hostTier = 'trusted';
        return Promise.resolve(got).then(async (ack) => {
          if (env.hook) await env.hook(msg, ack);
          resolve(ack);
        });
      };
      // offlineGo: the socket closed with the go on it (lost here); the page has reconnected by the time it reads it
      if (msg.fn === 'go' && env.offlineGo) return resolve({ t: 'ack', id, ok: false, error: 'offline' });
      // holdGo: the go stays on the wire until the test delivers it (env.held())
      if (msg.fn === 'go' && env.holdGo) env.held = deliver;
      else deliver();
    });
  };
  const mirror = { get: () => ({ settings: { songTapAction: 'switch' } }) };
  env.rc = createRemoteController({ request, tier: () => env.pageTier, store: mirror, onRefuse: () => {},
    timers: ck.timers });
  env.rc.addEventListener('busy', (e) => env.busy.push(e.detail));
  /** Move the clock (remote-host's ctl timer runs) and hand the page every feed frame published so far. */
  env.step = async (ms = 120) => {
    env.ck.advance(ms);
    await tick();
    for (const f of feed.splice(0)) if (f.t === 'ctl') env.rc.onCtl(f);
    await tick();
  };
  /** Drive the clock until `p` settles (at most `max` ms). */
  env.until = async (p, max = 8000) => {
    let done = false;
    let v;
    p.then((x) => {
      done = true;
      v = x;
    });
    for (let t = 0; t < max && !done; t += 50) await env.step(50);
    await tick();
    assert.ok(done, 'settled');
    return v;
  };
  env.fns = () => env.sent.map((m) => m.fn);
  env.at = async (i) => {
    assert.equal(await ctl.selectSong(env.ids[i], { index: i }), true);
    await env.step(200);
  };
  return env;
}

test('TAPGO T2: rapid switch taps against the real remote-host budget never leave the tap\'s cue on the Mac',
  async () => {
    const env = await setup();
    const { ctl, ids } = env;
    await env.at(2);
    const outcome = [];
    for (const i of [3, 4, 6, 7, 8, 9, 10, 11]) {
      await env.until(env.rc.tapSong(ids[i], { index: i }));
      outcome.push(`${i}:${env.store.currentIndex() === i ? 'switched' : 'not'}`);
      assert.equal(ctl.status.cue, null, `no cue left after the tap on ${i} (${outcome.join(' | ')})`);
      env.ck.advance(100); // the next tap about 100 ms later
    }
    assert.ok(outcome.some((x) => x.endsWith(':not')), `the budget refused some taps: ${outcome.join(' | ')}`);
    assert.ok(env.fns().includes('clearCue'), 'a refused go was followed by clearCue');
    console.log(`# T2 taps: ${outcome.join(' | ')}`);
    ctl.dispose();
  });

test('TAPGO T8: a go that times out on the page while the Mac waits for the samples is left alone; the song plays',
  async () => {
    const env = await setup();
    const { ctl, engine, ids } = env;
    await env.at(2);
    engine.forget('ep-rhodes');
    const t = env.rc.tapSong(ids[5], { index: 5 });
    for (let i = 0; i < 5 && !env.pending.has('go'); i++) await tick();
    await env.step(200); // the feed shows the tap's own cue and the GO waiting
    assert.deepEqual(ctl.status.go, { id: ids[5], index: 5, waiting: true });
    env.pending.get('go')(); // the page's 10 s ack timer fires first
    assert.equal(await env.until(t), null);
    await env.step(500);
    assert.equal(env.fns().includes('clearCue'), false, 'no clearCue after a timeout');
    assert.deepEqual(ctl.status.go, { id: ids[5], index: 5, waiting: true }, 'the Mac still waits');
    engine.land('ep-rhodes');
    await env.step(200);
    assert.equal(env.store.currentIndex(), 5, 'the tapped song plays');
    ctl.dispose();
  });

test('TAPGO T9: the Mac player taps a cold song during the iPad\'s wait: the iPad leaves it alone and it plays',
  async () => {
    const env = await setup();
    const { ctl, engine, ids } = env;
    await env.at(2);
    engine.forget('ep-rhodes');
    engine.forget('upright-piano');
    const t = env.rc.tapSong(ids[5], { index: 5 });
    for (let i = 0; i < 5 && !env.pending.has('go'); i++) await tick();
    await env.step(200);
    const mac = ctl.tapSong(ids[13], { index: 13 }); // the Mac player: their tap replaces the iPad's
    assert.deepEqual(ctl.status.go, { id: ids[13], index: 13, waiting: true });
    engine.land('ep-rhodes'); // the iPad's go answers false (replaced)
    assert.equal(await env.until(t), false);
    await env.step(500);
    assert.equal(env.fns().includes('clearCue'), false, 'no clean-up after a go answered false');
    assert.deepEqual(ctl.status.go, { id: ids[13], index: 13, waiting: true }, 'the Mac player\'s switch still waits');
    engine.land('upright-piano');
    assert.equal(await env.until(mac), true);
    assert.equal(env.store.currentIndex(), 13, 'the Mac player\'s tap wins');
    ctl.dispose();
  });

test('TAPGO T10: a go answered false while the feed still shows the tap\'s own cue: no clean-up', async () => {
  const env = await setup();
  const { ctl, engine, ids } = env;
  await env.at(2);
  engine.forget('ep-rhodes');
  const t = env.rc.tapSong(ids[5], { index: 5 });
  for (let i = 0; i < 5 && !env.pending.has('go'); i++) await tick();
  await env.step(200);
  // Edit selects another song: the waiting GO is dropped (go answers false), the cue stays (selectSong keeps it)
  await ctl.selectSong(ids[7], { index: 7 });
  await env.step(200); // the feed is fresh: the tap's own cue, no GO waiting
  assert.equal(env.rc.status.go, null);
  engine.land('ep-rhodes');
  assert.equal(await env.until(t), false);
  await env.step(500);
  assert.deepEqual(env.rc.status.cue, { id: ids[5], index: 5 }, 'the feed shows the tap\'s own cue');
  assert.equal(env.fns().includes('clearCue'), false, 'a false answer never cleans up');
  ctl.dispose();
});

test('TAPGO T8: a go still on the wire when the page times out is left alone (the feed shows the tap\'s cue, no '
  + 'GO yet); when it lands, the tapped song plays', async () => {
  const env = await setup();
  const { ctl, ids } = env;
  await env.at(2);
  env.holdGo = true;
  const t = env.rc.tapSong(ids[6], { index: 6 });
  for (let i = 0; i < 5 && !env.held; i++) await tick();
  await env.step(200);
  assert.deepEqual(env.rc.status.cue, { id: ids[6], index: 6 });
  assert.equal(env.rc.status.go, null, 'the Mac has not seen the go yet');
  env.pending.get('go')(); // the page's ack timer
  assert.equal(await env.until(t), null);
  await env.step(500);
  assert.equal(env.fns().includes('clearCue'), false, 'a timeout never cleans up: the go may still run');
  await env.held(); // the go reaches the Mac late
  await env.step(200);
  assert.equal(env.store.currentIndex(), 6, 'the tapped song plays, not the one after it');
  ctl.dispose();
});

/** A tap whose go the Mac refuses 'not-trusted' (a refusal before it ran), with `between` run after the cueSong. */
async function refusedTap(env, i, between) {
  env.hook = async (msg) => {
    if (msg.fn !== 'cueSong') return;
    env.hook = null;
    await env.step(200); // the feed shows the cue
    if (between) await between();
    env.refuseGo = true; // the go is refused before it runs
  };
  const r = await env.until(env.rc.tapSong(env.ids[i], { index: i }));
  env.refuseGo = false;
  return r;
}

test('TAPGO T2 / T8: a go refused before it ran, the feed showing the tap\'s cue and no GO: clearCue, no cue left',
  async () => {
    const env = await setup();
    const { ctl, ids } = env;
    await env.at(2);
    assert.equal(await refusedTap(env, 6), null);
    assert.ok(env.fns().includes('clearCue'));
    assert.equal(ctl.status.cue, null, 'the tap\'s cue is taken back');
    assert.equal(env.store.currentIndex(), 2);
    assert.equal(ids.length > 6, true);
    ctl.dispose();
  });

test('TAPGO T9: a refused go while the Mac shows another cue (a PC cue): it is left alone', async () => {
  const env = await setup();
  const { ctl, ids } = env;
  await env.at(2);
  await refusedTap(env, 6, async () => {
    ctl.cueSong(ids[9], { index: 9 }); // a Program Change on 'cue' on the Mac
    await env.step(200);
  });
  assert.equal(env.fns().includes('clearCue'), false);
  assert.deepEqual(ctl.status.cue, { id: ids[9], index: 9 }, 'the other cue stays');
  ctl.dispose();
});

test('TAPGO T9: a refused tap with no index (a song list) while the Mac shows another song\'s cue: left alone',
  async () => {
    const env = await setup();
    const { ctl, ids } = env;
    await env.at(2);
    env.hook = async (msg) => {
      if (msg.fn !== 'cueSong') return;
      env.hook = null;
      await env.step(200);
      ctl.cueSong(ids[9], { index: 9 }); // a Program Change on 'cue' on the Mac
      await env.step(200);
      env.refuseGo = true;
    };
    await env.until(env.rc.tapSong(ids[6]));
    env.refuseGo = false;
    assert.equal(env.fns().includes('clearCue'), false, 'only the song id can tell the cues apart here');
    assert.deepEqual(ctl.status.cue, { id: ids[9], index: 9 }, 'the other cue stays');
    ctl.dispose();
  });

test('TAPGO T9: a refused go while the Mac cues the same song at its other place in the setlist: left alone',
  async () => {
    const env = await setup();
    const { ctl, store } = env;
    const o = store.get().songOrder;
    store.addSetlist('Twice', [o[0], o[1], o[2], o[3], o[1]], { select: true });
    await tick();
    env.ids = store.navIds();
    assert.equal(env.ids[4], env.ids[1], 'the song is in the setlist twice');
    await env.at(2);
    await refusedTap(env, 1, async () => {
      ctl.cueSong(env.ids[4], { index: 4 }); // the Mac player cues the song's second place
      await env.step(200);
    });
    assert.equal(env.fns().includes('clearCue'), false, 'the same song at another index is not the tap\'s cue');
    assert.deepEqual(ctl.status.cue, { id: env.ids[4], index: 4 }, 'the other cue stays');
    ctl.dispose();
  });

test('TAPGO T9: a refused go while a GO waits on the Mac (the player pressed GO on the cue): it is left alone',
  async () => {
    const env = await setup();
    const { ctl, engine, ids } = env;
    await env.at(2);
    engine.forget('ep-rhodes');
    let macGo = null;
    await refusedTap(env, 5, async () => {
      macGo = ctl.go(); // the Mac player presses GO on the tap's cue: a GO waits for the samples
      await env.step(200);
    });
    assert.equal(env.fns().includes('clearCue'), false, 'clearCue would cancel the waiting GO');
    assert.deepEqual(ctl.status.go, { id: ids[5], index: 5, waiting: true });
    engine.land('ep-rhodes');
    assert.equal(await env.until(macGo), true);
    assert.equal(env.store.currentIndex(), 5, 'the GO plays');
    ctl.dispose();
  });

test('TAPGO T9: a refused go while the feed shows no cue (Prev replaced it): nothing is sent', async () => {
  const env = await setup();
  const { ctl } = env;
  await env.at(2);
  await refusedTap(env, 6, async () => {
    await ctl.prevSong(); // Prev on the Mac: the cue is dropped and the switch is done
    await env.step(200);
  });
  assert.equal(env.store.currentIndex(), 1);
  assert.equal(env.fns().includes('clearCue'), false, 'no cue of the tap\'s own: nothing to take back');
  ctl.dispose();
});

test('TAPGO T11: the device stops being trusted before the clean-up: no clearCue is sent', async () => {
  const env = await setup();
  const { ctl, ids } = env;
  await env.at(2);
  await refusedTap(env, 6, async () => {
    env.pageTier = 'control'; // Make control on the Mac: the page learns it before its go
  });
  assert.equal(env.fns().includes('clearCue'), false, 'an untrusted device sends nothing');
  assert.deepEqual(ctl.status.cue, { id: ids[6], index: 6 }, 'the cue stays (the Mac player can clear it)');
  ctl.dispose();
});

test('TAPGO T12: after a refused tap the clean-up can\'t apply to (a PC cue on another song), a tap 900 ms later is '
  + 'sent, not dropped as busy', async () => {
  const env = await setup();
  const { ctl, ids } = env;
  await env.at(2);
  env.hook = async (msg) => {
    if (msg.fn !== 'cueSong') return;
    env.hook = null;
    await env.step(200);
    ctl.cueSong(ids[9], { index: 9 }); // a Program Change on 'cue' on the Mac
    await env.step(200);
    env.refuseGo = true;
  };
  const first = env.rc.tapSong(ids[6], { index: 6 });
  for (let t = 0; t < 400 && !env.fns().includes('go'); t += 50) await env.step(50);
  assert.ok(env.fns().includes('go'), 'the first tap\'s go was sent (and refused)');
  env.refuseGo = false;
  for (let t = 0; t < 900; t += 50) await env.step(50);
  const second = env.rc.tapSong(ids[11], { index: 11 });
  await tick();
  assert.deepEqual(env.busy, [], 'the second tap is not dropped');
  assert.ok(env.sent.some((m) => m.fn === 'cueSong' && m.args[0] === ids[11]), 'the second tap is sent');
  await env.until(first);
  await env.until(second);
  assert.equal(env.fns().includes('clearCue'), false, 'the PC cue was never the tap\'s own');
  assert.equal(env.store.currentIndex(), 11, 'the second tap plays');
  ctl.dispose();
});

test('TAPGO T14: a go answered \'offline\' (it may have been sent, and it may run) is not cleaned up: the cue stays',
  async () => {
    const env = await setup();
    const { ctl, ids } = env;
    await env.at(2);
    env.hook = async (msg) => {
      if (msg.fn !== 'cueSong') return;
      env.hook = null;
      await env.step(200); // the feed shows the tap's own cue and no GO
      env.offlineGo = true;
    };
    assert.equal(await env.until(env.rc.tapSong(ids[6], { index: 6 })), null);
    env.offlineGo = false;
    await env.step(4000);
    assert.equal(env.fns().includes('clearCue'), false, '\'offline\' is not in TAP_CLEAN_ERRORS');
    assert.deepEqual(ctl.status.cue, { id: ids[6], index: 6 }, 'the cue stays (GO plays it; the next tap drops it)');
    ctl.dispose();
  });

test('TAPGO T14: the in-flight guard is held through the clean-up: a re-tap meanwhile is dropped, so a late clearCue '
  + 'read off a stale frame can never cancel its GO', async () => {
  const env = await setup();
  const { ctl, engine, ids } = env;
  await env.at(2);
  engine.forget('ep-rhodes'); // song 5 is cold: a GO on it would wait, and a clearCue would cancel it
  env.hook = async (msg) => {
    if (msg.fn !== 'cueSong') return;
    env.hook = null;
    env.refuseGo = true; // refused before the feed shows the cue: the clean-up waits and looks again
  };
  const first = env.rc.tapSong(ids[5], { index: 5 });
  await tick();
  await tick();
  assert.ok(env.fns().includes('go'), 'the go was sent (and refused)');
  env.refuseGo = false;
  await env.step(100); // a frame: the tap's own cue, no GO (the clean-up is still waiting)
  const again = await env.rc.tapSong(ids[5], { index: 5 });
  assert.equal(again, false);
  assert.deepEqual(env.busy, [{ fn: 'tapSong', why: 'in-flight' }], 'the re-tap is dropped while the clean-up runs');
  assert.equal(env.fns().filter((f) => f === 'go').length, 1, 'no second GO that a stale clearCue could cancel');
  await env.until(first);
  assert.equal(ctl.status.go, null);
  engine.land('ep-rhodes');
  ctl.dispose();
});

test('TAPGO T2: a second switch tap while the first is still on the wire is dropped (busy), not interleaved',
  async () => {
    const env = await setup();
    const { ctl, engine, ids } = env;
    await env.at(2);
    engine.forget('ep-rhodes');
    const t1 = env.rc.tapSong(ids[5], { index: 5 });
    for (let i = 0; i < 5 && !env.pending.has('go'); i++) await tick();
    const before = env.sent.length;
    assert.equal(await env.rc.tapSong(ids[7], { index: 7 }), false, 'the second tap is dropped');
    assert.equal(env.sent.length, before, 'nothing sent for it');
    assert.deepEqual(env.busy.at(-1), { fn: 'tapSong', why: 'in-flight' });
    engine.land('ep-rhodes');
    assert.equal(await env.until(t1), true);
    assert.equal(env.store.currentIndex(), 5);
    env.ck.advance(2000);
    assert.equal(await env.until(env.rc.tapSong(ids[7], { index: 7 })), true, 'once settled, a tap goes through');
    assert.equal(env.store.currentIndex(), 7);
    ctl.dispose();
  });
