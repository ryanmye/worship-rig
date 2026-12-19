// Full remote §9 step 9 (REMOTE-FULL §4.5): app/remote/full/meters.js, the page's meter + spectrum feed. What the
// views read is what the device subscribes to (one `sub` per change), topics nobody read for 2 s are dropped unless a
// meter of that kind is still on screen asleep, a hidden page or a new socket sends at once, the spectrum is full
// access's only (engine.ctx never runs below it), frames decode into what meter.js / levelMeter / eq-keyboard read,
// and a stale, malformed or missing frame reads as no sound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMeterFeed, IDLE_MS, STALE_MS, CHECK_MS, SAMPLE_RATE } from '../../../app/remote/full/meters.js';
import { encodeMeters, LEVEL_FLOOR_DB, BINS } from '../../../app/js/shared/meter-feed.js';
import { AnalyserFacade } from '../../../app/js/shared/analyser-facade.js';
import { createRemoteEngine, ABSENT } from '../../../app/remote/full/remote-engine.js';
import { fakeClock } from './full-fakes.mjs';

function feed(o = {}) {
  const clock = fakeClock();
  const sent = [];
  let tier = o.tier === undefined ? 'trusted' : o.tier;
  let hidden = false;
  let vis = { level: false, meter: false };
  let wakes = 0;
  const f = createMeterFeed({
    send: (m) => sent.push(m), tier: () => tier, visible: () => vis, hidden: () => hidden, wake: () => wakes++,
    timers: clock.timers, now: clock.now,
  });
  return {
    f, clock, sent,
    subs: () => sent.map((m) => m.meters),
    last: () => sent.at(-1) && sent.at(-1).meters,
    setTier(t) {
      tier = t;
      f.onTier();
    },
    setHidden(h) {
      hidden = h;
      f.onHidden();
    },
    setVisible(v) {
      vis = v;
    },
    wakes: () => wakes,
  };
}
const spectrum = (hz, db) => {
  const left = new Float32Array(BINS).fill(-120);
  left[Math.round(hz / (SAMPLE_RATE / 2 / BINS))] = db;
  return { left, right: null, sampleRate: SAMPLE_RATE };
};

test('reads subscribe: one sub per turn for every topic read; reading what is subscribed sends nothing', () => {
  const r = feed();
  r.f.slotLevel(0);
  r.f.slotLevel(2);
  r.f.slotLevel(0);
  r.f.analyserL.getFloatTimeDomainData(new Float32Array(8));
  assert.equal(r.sent.length, 0, 'not inside the turn');
  r.clock.advance(0);
  assert.deepEqual(r.sent, [{ t: 'sub', meters: { slots: [0, 2], out: true, rta: false } }]);
  for (let k = 0; k < 10; k++) {
    r.f.slotLevel(2);
    r.f.analyserR.context.state; // meter.js reads the context first
    r.clock.advance(100);
  }
  assert.equal(r.sent.length, 1, 'nothing new');
  assert.equal(r.f.slotLevel(99), null, 'out of range: no topic');
  assert.equal(r.f.slotLevel(-1), null);
});

test('a topic nobody read for 2 s is dropped; one whose meters sleep on screen stays; a hidden page drops all at '
  + 'once and the visible one asks again', () => {
  const r = feed();
  r.f.slotLevel(1);
  r.f.slotLevel(3);
  r.clock.advance(0);
  for (let t = 0; t < IDLE_MS + CHECK_MS * 2; t += 100) {
    r.f.slotLevel(1); // slot 3's strip went off screen
    r.clock.advance(100);
  }
  assert.deepEqual(r.last(), { slots: [1], out: false, rta: false });
  r.setVisible({ level: true, meter: false }); // slot 1's bar is on screen, asleep (silent): no reads
  r.clock.advance(IDLE_MS * 3);
  assert.deepEqual(r.last().slots, [1], 'kept while a strip bar is on screen');
  r.setVisible({ level: false, meter: false });
  r.clock.advance(IDLE_MS + CHECK_MS);
  assert.deepEqual(r.last(), { slots: [], out: false, rta: false }, 'off screen: dropped');
  assert.equal(r.clock.pending(), 0, 'no timer left running with nothing subscribed');
  // hidden: at once, whatever was read
  r.f.slotLevel(0);
  r.clock.advance(0);
  const n = r.sent.length;
  r.setHidden(true);
  assert.equal(r.sent.length, n + 1);
  assert.deepEqual(r.last(), { slots: [], out: false, rta: false });
  r.f.slotLevel(0); // a stray read while hidden
  r.clock.advance(0);
  assert.equal(r.sent.length, n + 1, 'nothing while hidden');
  r.setHidden(false);
  assert.deepEqual(r.last().slots, [0], 'visible again: asked again');
});

test('a new socket gets the subscription again; offline sends nothing', () => {
  const r = feed();
  r.f.slotLevel(0);
  r.clock.advance(0);
  r.f.onWelcome();
  assert.equal(r.sent.length, 2);
  assert.deepEqual(r.sent[1], r.sent[0]);
  const off = feed({ tier: null });
  off.f.slotLevel(0);
  off.clock.advance(0);
  assert.equal(off.sent.length, 0);
});

test('frames decode into slotLevel and the analysers; stale reads none; a malformed frame is ignored; sound wakes '
  + 'sleeping meters (at most every 250 ms)', () => {
  const r = feed();
  assert.equal(r.f.slotLevel(0), null, 'no frame yet');
  assert.equal(r.f.analyserL.context.state, 'suspended');
  r.f.onMeters(encodeMeters({ out: [0.5, 0.25], slots: [{ peak: 0.1, rms: 0.05 }, null] }));
  const l = r.f.slotLevel(0);
  assert.ok(Math.abs(20 * Math.log10(l.peak) - 20 * Math.log10(0.1)) <= 0.25, `peak ${l.peak}`);
  assert.ok(Math.abs(20 * Math.log10(l.rms) - 20 * Math.log10(0.05)) <= 0.25);
  assert.equal(r.f.slotLevel(1).peak, 0, 'the floor reads 0');
  assert.equal(r.f.analyserL.context.state, 'running');
  const buf = new Float32Array(2048);
  r.f.analyserL.getFloatTimeDomainData(buf);
  assert.ok(Math.abs(buf[0] - 0.5) < 0.03 && buf[1] === 0, 'the peak at index 0 (meter.js takes the max)');
  r.f.analyserR.getFloatTimeDomainData(buf);
  assert.ok(Math.abs(buf[0] - 0.25) < 0.02);
  assert.equal(r.wakes(), 1, 'sound woke the meters');
  r.f.onMeters(encodeMeters({ out: [0.5, 0.5] }));
  assert.equal(r.wakes(), 1, 'not again within 250 ms');
  r.clock.advance(300);
  r.f.onMeters(encodeMeters({ out: [0, 0] }));
  assert.equal(r.wakes(), 1, 'silence wakes nothing');
  r.f.onMeters({ t: 'm', o: [1, 2, 3] });
  r.f.onMeters({ t: 'm', f: 'not base64!' });
  assert.equal(r.f.stats().bad, 2);
  r.clock.advance(STALE_MS);
  assert.equal(r.f.slotLevel(0), null, 'stale: no level (the bars fall to rest)');
  r.f.analyserL.getFloatTimeDomainData(buf);
  assert.equal(buf[0], 0);
  assert.equal(r.f.analyserL.context.state, 'suspended');
});

test('the spectrum (N8): full access asks for it by reading engine.ctx and draws each new frame once; below full '
  + 'access ctx never runs, rta is never asked, an f that comes anyway is not drawn', () => {
  const r = feed();
  assert.equal(r.f.ctx.state, 'suspended', 'nothing to draw yet');
  r.clock.advance(0);
  assert.deepEqual(r.last(), { slots: [], out: false, rta: true }, 'reading ctx.state asked for it');
  r.f.onMeters(encodeMeters({ spectrum: spectrum(1000, -20) }));
  assert.equal(r.f.ctx.state, 'running', 'a new frame');
  assert.equal(r.f.ctx.sampleRate, SAMPLE_RATE);
  const arr = new Float32Array(BINS);
  r.f.analyserL.getFloatFrequencyData(arr);
  const bin = Math.round(1000 / (SAMPLE_RATE / 2 / BINS));
  assert.ok(arr[bin] > -25 && arr[bin] <= -19, `1 kHz ${arr[bin]}`);
  assert.equal(arr[0], LEVEL_FLOOR_DB, 'below 20 Hz: the floor');
  assert.equal(r.f.ctx.state, 'suspended', 'drawn: no redraw until the next frame');
  r.clock.advance(STALE_MS);
  assert.equal(r.f.ctx.state, 'running', 'gone stale: drawn once more…');
  r.f.analyserL.getFloatFrequencyData(arr);
  assert.ok(arr.every((v) => v === LEVEL_FLOOR_DB), '…at the floor');
  assert.equal(r.f.ctx.state, 'suspended', 'then not at all');
  // nobody reads it for 2 s (the EQ closed): dropped
  r.clock.advance(IDLE_MS + CHECK_MS);
  assert.equal(r.last().rta, false);
  // control / charts
  for (const t of ['control', 'charts']) {
    const c = feed({ tier: t });
    for (let k = 0; k < 5; k++) assert.equal(c.f.ctx.state, 'suspended');
    c.f.slotLevel(0);
    c.clock.advance(0);
    assert.ok(c.sent.every((m) => m.meters.rta === false), `${t}: rta never asked`);
    c.f.onMeters(encodeMeters({ out: [0.1, 0.1], spectrum: spectrum(1000, -20) }));
    assert.equal(c.f.ctx.state, 'suspended', `${t}: no spectrum drawn`);
    const a = new Float32Array(BINS);
    c.f.analyserL.getFloatFrequencyData(a);
    assert.ok(a.every((v) => v === LEVEL_FLOOR_DB));
    assert.ok(c.f.slotLevel(0) === null || c.f.slotLevel(0).peak === 0, 'levels as usual');
    assert.equal(c.f.analyserL.context.state, 'running', `${t}: the output level runs`);
  }
  // full access lowered while subscribed: rta goes at once
  const d = feed();
  d.f.ctx.state;
  d.clock.advance(0);
  assert.equal(d.last().rta, true);
  d.setTier('control');
  assert.equal(d.last().rta, false);
});

test('the engine stub carries the feed’s analysers and ctx; the shared facade is the bridge’s', () => {
  const r = feed();
  const e = createRemoteEngine({ meters: r.f });
  assert.equal(e.analyserL, r.f.analyserL);
  assert.equal(e.analyserR, r.f.analyserR);
  assert.equal(e.ctx, r.f.ctx);
  assert.ok(e.analyserL instanceof AnalyserFacade);
  assert.equal(e.analyserL.fftSize, 2048);
  assert.equal(e.analyserL.frequencyBinCount, BINS);
  assert.ok(!ABSENT.includes('analyserL') && ABSENT.includes('slotLevel'));
  const bare = createRemoteEngine();
  assert.equal(bare.analyserL, undefined, 'no feed: an engine without analysers');
});
