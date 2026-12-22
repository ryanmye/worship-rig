// Engine test suites, run in-page (Chromium) by run.mjs. Offline suites inject a seeded OfflineAudioContext.
import { AudioEngine, buildIR, followVoicing } from '/js/engine/index.js';
import { eqSuites } from './eq-suites.mjs';
import { clickSuites } from './click-suites.mjs';
import { setNow } from '/js/shared/automation.js'; // v11-scenes: sceneGlide's positive control (a hard step)

const SR = 44100;
const MANIFEST = '/__fixtures/manifest.json';
const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
/** CI-1: ctx.resume() on a normal box (CONTRACT_CHANGES lowres2: 5–9 ms); audioSleep forgives only resume beyond it. */
const WAKE_RESUME_NOMINAL_MS = 10;

// ----- helpers ---------------------------------------------------------------------------------------------------
function mkCtx(sec, sr = SR) {
  return new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(sec * sr), sampleRate: sr });
}
async function mkEngine(ctx, opts = {}) {
  const e = new AudioEngine({ context: ctx, seed: 7, manifestUrl: MANIFEST, instrumentModules: false, ...opts });
  await e.start();
  return e;
}
function slot(type, id, extra = {}) {
  return { instrument: { type, id }, gain: 1, sends: { reverb: 0, delay: 0, chorus: 0 }, ...extra };
}
function patch(slots, fx = {}, more = {}) {
  const s = [null, null, null, null];
  for (const [i, v] of Object.entries(slots)) s[i] = v;
  return { slots: s, fx, ...more };
}
async function use(engine, p, when = 0) {
  const tok = await engine.prepare(p);
  if (!engine.commit(tok, { when })) throw new Error('commit refused');
}
function mono(buf) {
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  const out = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) out[i] = 0.5 * (L[i] + R[i]);
  return out;
}
function rms(d, sr, a, b) {
  const i0 = Math.max(0, Math.floor(a * sr));
  const i1 = Math.min(d.length, Math.floor(b * sr));
  let s = 0;
  for (let i = i0; i < i1; i++) s += d[i] * d[i];
  return Math.sqrt(s / Math.max(1, i1 - i0));
}
function peakAbs(d, sr, a, b) {
  let m = 0;
  for (let i = Math.floor(a * sr); i < Math.min(d.length, Math.floor(b * sr)); i++) m = Math.max(m, Math.abs(d[i]));
  return m;
}
/** Minimum 10 ms-window RMS (dBFS) over [a, b]. */
function minWindowDb(d, sr, a, b, win = 0.01) {
  let min = Infinity;
  let at = a;
  for (let t = a; t + win <= b; t += win) {
    const v = db(rms(d, sr, t, t + win));
    if (v < min) {
      min = v;
      at = t;
    }
  }
  return { min, at };
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}
/** Magnitude spectrum of [a,b] (Hann, zero-padded to n). */
function spectrum(d, sr, a, b, n = 32768) {
  const i0 = Math.floor(a * sr);
  const len = Math.min(n, Math.floor((b - a) * sr));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < len; i++) re[i] = d[i0 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)));
  fft(re, im);
  const mag = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
  return { mag, binHz: sr / n };
}
/** Peak frequency with parabolic interpolation (log magnitude). */
function peakHz(d, sr, a, b, lo = 30, hi = 5000) {
  const { mag, binHz } = spectrum(d, sr, a, b);
  let k = 0;
  let m = -1;
  for (let i = Math.ceil(lo / binHz); i < Math.min(mag.length - 1, hi / binHz); i++) if (mag[i] > m) { m = mag[i]; k = i; }
  const y0 = Math.log(mag[k - 1] + 1e-20), y1 = Math.log(mag[k] + 1e-20), y2 = Math.log(mag[k + 1] + 1e-20);
  const p = (0.5 * (y0 - y2)) / (y0 - 2 * y1 + y2);
  return (k + p) * binHz;
}
function bandMag(d, sr, a, b, f) {
  const { mag, binHz } = spectrum(d, sr, a, b);
  const k = Math.round(f / binHz);
  let m = 0;
  for (let i = k - 3; i <= k + 3; i++) m = Math.max(m, mag[i]);
  return m;
}
/**
 * Click detector (SPEC §11): flags samples where the first difference exceeds 6 × its local median. It must also
 * exceed 4.5 × the local RMS of the first difference: for dense chords (≈ Gaussian) max/median alone reaches 6 by
 * chance, a real click is far above both. (A second-difference "HF" variant was tried and rejected: it fires on
 * the corners of band-limited triangle waves.) Positive control: clickDetectorSelfTest.
 */
function clicks(d, sr, a, b, floor = 1e-3) {
  const i0 = Math.max(2, Math.floor(a * sr));
  const i1 = Math.min(d.length, Math.floor(b * sr));
  const n = i1 - i0;
  const d1 = new Float32Array(n);
  const d2 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = i0 + i;
    d1[i] = Math.abs(d[k] - d[k - 1]);
    d2[i] = Math.abs(d[k] - 2 * d[k - 1] + d[k - 2]);
  }
  const found = [];
  for (const h of [d1]) {
    const B = 256;
    const nb = Math.ceil(n / B);
    const med = new Float64Array(nb);
    const ms = new Float64Array(nb);
    for (let bi = 0; bi < nb; bi++) {
      const seg = Array.from(h.subarray(bi * B, Math.min(n, (bi + 1) * B)));
      let q = 0;
      for (const v of seg) q += v * v;
      seg.sort((x, y) => x - y);
      med[bi] = seg[seg.length >> 1] || 0;
      ms[bi] = seg.length ? q / seg.length : 0;
    }
    for (let i = 0; i < n; i++) {
      const bi = Math.floor(i / B);
      const lo = Math.max(0, bi - 4);
      const hi = Math.min(nb - 1, bi + 4);
      const cand = Array.from(med.subarray(lo, hi + 1)).sort((x, y) => x - y);
      const lm = cand[cand.length >> 1];
      let q = 0;
      for (let k = lo; k <= hi; k++) q += ms[k];
      const lr = Math.sqrt(q / (hi - lo + 1));
      if (h[i] > floor && h[i] > 6 * lm && h[i] > 4.5 * lr) {
        found.push({ t: (i0 + i) / sr, dd: h[i], lm, order: h === d1 ? 1 : 2 });
        i += B;
      }
    }
  }
  return found.sort((x, y) => x.t - y.t);
}
/** Injects an impulse into the FX sum at `at`; returns (rendered) => master-chain latency in seconds. */
function chainLatencyProbe(e, at) {
  const b = new AudioBuffer({ length: 4, numberOfChannels: 1, sampleRate: e.ctx.sampleRate });
  b.getChannelData(0)[0] = 0.5;
  const s = new AudioBufferSourceNode(e.ctx, { buffer: b });
  s.connect(e.fx.sum);
  s.start(at);
  return (d) => {
    const sr = e.ctx.sampleRate;
    for (let i = Math.floor(at * sr); i < d.length; i++) if (Math.abs(d[i]) > 1e-4) return i / sr - at;
    return 0;
  };
}
const settle = () => new Promise((r) => setTimeout(r, 60));
function centroid(d, sr, a, b) {
  const { mag, binHz } = spectrum(d, sr, a, b, 16384);
  let s = 0, w = 0;
  for (let i = 1; i < mag.length; i++) { s += mag[i] * i * binHz; w += mag[i]; }
  return s / w;
}

// ----- offline suites --------------------------------------------------------------------------------------------
export const offline = {
  async sustainDeferral() {
    const run = async (pedal) => {
      const ctx = mkCtx(2.5);
      const e = await mkEngine(ctx);
      await use(e, patch({ 0: slot('synth', 'sub-bass') }));
      if (pedal) e.sustain(true, { when: 0.1 });
      e.noteOn(60, 100, { when: 0.2 });
      e.noteOff(60, { when: 0.5 });
      if (pedal) e.sustain(false, { when: 1.5 });
      const d = mono(await ctx.startRendering());
      return { mid: db(rms(d, SR, 1.0, 1.4)), end: db(rms(d, SR, 2.1, 2.5)) };
    };
    const withPedal = await run(true);
    const without = await run(false);
    const pass = withPedal.mid > -40 && withPedal.end < -90 && without.mid < -90;
    return { pass, withPedal, without };
  },

  async restrike() {
    const ctx = mkCtx(1.6);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0 } }) }));
    e.sustain(true, { when: 0.05 });
    e.noteOn(60, 100, { when: 0.2 });
    e.noteOff(60, { when: 0.4 });
    e.noteOn(60, 100, { when: 0.7 });
    e.noteOff(60, { when: 0.9 });
    const d = mono(await ctx.startRendering());
    await settle();
    const st = e._debugStats();
    const first = db(rms(d, SR, 0.4, 0.65));
    const second = db(rms(d, SR, 1.0, 1.5));
    const pass = st.voices === 1 && e.pedaled.size === 1 && Math.abs(first - second) < 1.5;
    return { pass, voices: st.voices, pedaled: e.pedaled.size, firstDb: first, secondDb: second };
  },

  // RESTRIKE (2.0.2): a loud C4, then a soft C4 struck while the pedal holds the first. The old voice releases over
  // 250 ms (it was a 30 ms fade); warm-pad's 1.2 s attack keeps the soft note quiet in the first 100 ms, so the
  // window 40-90 ms after the re-strike shows the old voice. Same scenario and bounds as native unit.perform
  // "RESTRIKE: a soft re-strike under the pedal leaves the loud tail ringing".
  async restrikeTail() {
    const run = async (loud) => {
      const ctx = mkCtx(2.0);
      const e = await mkEngine(ctx, { instrumentModules: true }); // the real synth.js warm-pad, as native
      await use(e, patch({ 0: slot('synth', 'warm-pad') }));
      e.sustain(true, { when: 0.05 });
      if (loud) {
        e.noteOn(60, 127, { when: 0.1 });
        e.noteOff(60, { when: 0.3 }); // pedaled
      }
      e.noteOn(60, 20, { when: 1.5 }); // the re-strike
      const L = (await ctx.startRendering()).getChannelData(0);
      return [db(rms(L, SR, 1.4, 1.5)), db(rms(L, SR, 1.54, 1.59)), db(rms(L, SR, 1.9, 2.0))];
    };
    const a = await run(true);
    const b = await run(false);
    const pass = a[1] > a[0] - 20 && a[1] < a[0] - 3 && a[1] > b[1] + 10 && Math.abs(a[2] - b[2]) < 1.5;
    return { pass, heldDb: a[0], tailDb: a[1], softAloneDb: b[1], lateDb: a[2], softLateDb: b[2] };
  },

  // RESTRIKE: at most 3 voices of one note per slot. Strikes under the pedal at 1.0, 1.05, 1.1: the third makes 4
  // voices of C4, so the voice re-struck at 1.0 is cut in 30 ms (stops at 1.1 + 1.3 × 0.03) instead of at 1.325.
  async restrikeCap() {
    const ctx = mkCtx(1.8);
    const e = await mkEngine(ctx, { instrumentModules: true }); // synth.js strings, as native unit.perform
    await use(e, patch({ 0: slot('synth', 'strings') }));
    e.sustain(true, { when: 0.05 });
    const v = [];
    for (const [on, off] of [[0.1, 0.3], [1.0, 1.02], [1.05, 1.07], [1.1, 1.12]]) {
      e.noteOn(60, 100, { when: on });
      v.push(e.sounding.get(60)[0].voice);
      e.noteOff(60, { when: off });
    }
    const stops = v.map((x) => x.stopAt);
    const tracked = e.restruck.length;
    await ctx.startRendering();
    await settle();
    const near = (x, y) => Math.abs(x - y) < 1e-5;
    const pass = near(stops[0], 1.1 + 1.3 * 0.03) && near(stops[1], 1.05 + 1.3 * 0.25) &&
      near(stops[2], 1.1 + 1.3 * 0.25) && stops[3] === Infinity && tracked === 2 && e._debugStats().voices === 1;
    return { pass, stops, tracked, voicesAfter: e._debugStats().voices };
  },

  async monoLowest() {
    const ctx = mkCtx(2.7);
    const e = await mkEngine(ctx);
    await use(e, patch({ 3: slot('synth', 'sub-bass', { mono: 'lowest', params: { tri: 0 } }) }));
    e.noteOn(48, 100, { when: 0.1 });
    e.noteOn(55, 100, { when: 0.5 }); // higher: must not change the pitch
    e.noteOn(43, 100, { when: 0.9 });
    e.noteOff(43, { when: 1.7 });
    const d = mono(await ctx.startRendering());
    const f1 = peakHz(d, SR, 0.25, 0.85);
    const f2 = peakHz(d, SR, 1.1, 1.65);
    const f3 = peakHz(d, SR, 1.95, 2.6);
    const ok = (f, midi) => Math.abs(f / (440 * 2 ** ((midi - 69) / 12)) - 1) < 0.005;
    return { pass: ok(f1, 48) && ok(f2, 43) && ok(f3, 48), f1, f2, f3 };
  },

  async split() {
    const ctx = mkCtx(1);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'soft-keys', { lowNote: 60 }), 3: slot('synth', 'sub-bass', { highNote: 59, mono: 'off' }) }));
    e.noteOn(50, 100, { when: 0.1 });
    e.noteOn(72, 100, { when: 0.1 });
    e.setTranspose(12);
    e.noteOn(55, 100, { when: 0.2 }); // physical 55 → bass slot even though it sounds 67
    const s50 = e.sounding.get(50).map((x) => x.slotIndex);
    const s72 = e.sounding.get(72).map((x) => x.slotIndex);
    const s55 = e.sounding.get(55).map((x) => [x.slotIndex, x.soundingNote]);
    e.setTranspose(0);
    e.noteOff(55, { when: 0.5 }); // released voices are exactly those recorded at noteOn
    const pass = s50.join() === '3' && s72.join() === '0' && s55.length === 1 && s55[0][0] === 3 && s55[0][1] === 67 && !e.sounding.has(55);
    await ctx.startRendering();
    return { pass, s50, s72, s55 };
  },

  async transposeFFT() {
    const ctx = mkCtx(3.3);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0 }, highNote: 127, mono: 'off' }) }));
    const cases = [
      { tr: 3, play: 57, expect: 60 }, // A3 → C4
      { tr: -6, play: 57, expect: 51 }, // tritone
      { tr: 1, play: 59, expect: 60 }, // octave boundary B3 → C4
      { tr: 17, play: 55, expect: 72 }, // +octave + 4th
    ];
    cases.forEach((c, i) => {
      e.setTranspose(c.tr);
      e.noteOn(c.play, 100, { when: 0.05 + i * 0.8 });
      e.noteOff(c.play, { when: 0.75 + i * 0.8 });
    });
    const d = mono(await ctx.startRendering());
    const res = cases.map((c, i) => {
      const f = peakHz(d, SR, 0.15 + i * 0.8, 0.7 + i * 0.8);
      const want = 440 * 2 ** ((c.expect - 69) / 12);
      return { ...c, f, want, err: f / want - 1 };
    });
    return { pass: res.every((r) => Math.abs(r.err) < 0.005), res };
  },

  async gaplessSwitch() {
    const ctx = mkCtx(9);
    const e = await mkEngine(ctx);
    const A = patch({ 1: slot('synth', 'warm-pad', { sends: { reverb: 0.5, delay: 0.15, chorus: 0.4 } }) }, { reverb: { size: 0.5 } });
    const B = patch({ 0: slot('sampler', 'test-keys'), 1: slot('synth', 'bell') }, { reverb: { size: 0.3 } });
    await use(e, A, 0);
    for (const n of [60, 64, 67]) e.noteOn(n, 100, { when: 0.1 });
    const oldInst = e.slots[1].inst;
    const tok = await e.prepare(B);
    const committed = e.commit(tok, { when: 1.5 });
    const stale = e.commit(tok, { when: 1.6 }); // double commit refused
    e.noteOn(72, 100, { when: 2.0 });
    const newGoesToNew = e.sounding.get(72).every((x) => x.instrument !== oldInst);
    const heldOnOld = e.sounding.get(60).some((x) => x.instrument === oldInst);
    e.noteOff(72, { when: 2.3 });
    for (const n of [60, 64, 67]) e.noteOff(n, { when: 3.0 });
    const d = mono(await ctx.startRendering());
    await settle();
    const w = minWindowDb(d, SR, 0.6, 3.0);
    const cl = clicks(d, SR, 1.3, 2.0);
    const st = e._debugStats();
    const pass = committed && !stale && newGoesToNew && heldOnOld && w.min > -60 && st.retiring === 0 && cl.length === 0;
    return { pass, minWindowDb: w.min, at: w.at, committed, stale, newGoesToNew, heldOnOld, retiringAfter: st.retiring, clicks: cl.slice(0, 3) };
  },

  async supersededPrepare() {
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx);
    const p1 = e.prepare(patch({ 0: slot('sampler', 'test-keys') }));
    const p2 = e.prepare(patch({ 0: slot('synth', 'bell') }));
    const [t1, t2] = await Promise.all([p1, p2]);
    const c1 = e.commit(t1);
    const c2 = e.commit(t2);
    const ok = !c1 && c2 && e.slots[0].ref.id === 'bell';
    await ctx.startRendering();
    return { pass: ok, c1, c2 };
  },

  async lofiBypassExact() {
    const render = async (lofi) => {
      const ctx = mkCtx(3);
      const e = await mkEngine(ctx, { lofi });
      await use(e, patch({ 0: slot('sampler', 'test-keys', { sends: { reverb: 0.3, delay: 0.2, chorus: 0.2 } }), 1: slot('synth', 'warm-pad', { sends: { reverb: 0.5, delay: 0.1, chorus: 0.4 } }) }));
      for (const n of [60, 64, 67]) e.noteOn(n, 90, { when: 0.1 });
      for (const n of [60, 64, 67]) e.noteOff(n, { when: 1.5 });
      return mono(await ctx.startRendering());
    };
    const a = await render(true);
    const b = await render(false);
    const a2 = await render(true);
    let maxDiff = 0;
    let selfDiff = 0;
    for (let i = 0; i < a.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
      selfDiff = Math.max(selfDiff, Math.abs(a[i] - a2[i]));
    }
    const level = db(rms(a, SR, 0.5, 1.5));
    // engaged then bypassed → wet chain disconnected again; lofi 1 darkens (centroid drops)
    const ctx = mkCtx(2);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'soft-keys', { params: { tone: 1, tri: 1 } }) }));
    e.noteOn(96, 100, { when: 0.05 });
    e.noteOn(84, 100, { when: 0.05 });
    e.setParam('fx.lofi.amount', 1, { when: 0.6 });
    e.setParam('fx.lofi.amount', 0, { when: 1.2 });
    const d = mono(await ctx.startRendering());
    await settle();
    const cOff = centroid(d, SR, 0.2, 0.55);
    const cOn = centroid(d, SR, 0.75, 1.15);
    const disconnected = e.fx.lofi._wetConnected === false && e.fx.lofi.engaged === false;
    // Chromium's offline renderer differs by ~1 ULP between *identical* renders (selfDiff), so "sample-exact" is
    // judged at float-noise level (≤ 2e-6 ≈ −114 dBFS) plus the structural check that the wet chain is detached.
    const neverBuilt = e.fx.lofi && !e.fx.lofi._wetConnected;
    const pass = maxDiff <= 2e-6 && level > -60 && disconnected && neverBuilt && Math.abs(cOn / cOff - 1) > 0.05;
    return { pass, maxDiff, selfDiff, levelDb: level, disconnected, centroidOff: cOff, centroidOn: cOn };
  },

  async delaySync() {
    const ctx = mkCtx(2.5);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'soft-keys', { sends: { reverb: 0, delay: 1, chorus: 0 } }) }, { delay: { sync: '1/8', feedback: 0.3, returnGain: 1 } }));
    e.setTempo(120); // 1/8 = 0.25 s
    const t = e.fx.delay.effectiveTime();
    const line = e.fx.delay.active.time;
    await ctx.startRendering();
    return { pass: Math.abs(t - 0.25) < 1e-9 && Math.abs(line - 0.25) < 1e-9, effectiveTime: t, lineTime: line };
  },

  async reverbSizeNoClick() {
    const ctx = mkCtx(4.5);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'warm-pad', { sends: { reverb: 0.8, delay: 0, chorus: 0 } }) }, { reverb: { size: 0.3 } }));
    for (const n of [57, 60, 64]) e.noteOn(n, 100, { when: 0.05 });
    e.setParam('fx.reverb.size', 0.9, { when: 1.5 });
    e.setParam('fx.reverb.size', 0.95, { when: 1.55 }); // debounced: only the last one is built
    const d = mono(await ctx.startRendering());
    const cl = clicks(d, SR, 1.2, 4.4);
    const key = e.fx.reverb.active.key;
    return { pass: cl.length === 0 && key.startsWith('8|'), clicks: cl.slice(0, 5), activeIR: key };
  },

  async stuckNoteFuzz() {
    const T = 20;
    const TAIL = 13;
    const ctx = mkCtx(T + TAIL, 32000);
    const e = await mkEngine(ctx);
    const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
    const patches = [
      patch({ 0: slot('sampler', 'test-keys', { sends: { reverb: 0.3, delay: 0.2, chorus: 0 } }), 1: slot('synth', 'warm-pad', { sends: { reverb: 0.5, delay: 0.1, chorus: 0.3 } }), 3: slot('synth', 'sub-bass', { mono: 'lowest', highNote: 59 }) }, { reverb: { size: 0.5 } }),
      patch({ 0: slot('synth', 'soft-keys', { lowNote: 55, sends: { reverb: 0.4, delay: 0.3, chorus: 0 } }), 2: slot('synth', 'bell', { sustain: false }) }, { reverb: { size: 0.3 }, delay: { time: 0.5 } }),
      patch({ 1: slot('synth', 'strings', { mono: 'highest' }), 2: slot('sampler', 'test-mp3', { octave: 1 }) }, { reverb: { size: 0.4 } }),
    ];
    await use(e, patches[0], 0);
    const times = Array.from({ length: 2000 }, () => rnd() * T).sort((a, b) => a - b);
    const counts = {};
    let pi = 0;
    for (const t of times) {
      const r = rnd();
      let kind;
      if (r < 0.4) { kind = 'on'; e.noteOn(36 + Math.floor(rnd() * 48), 1 + Math.floor(rnd() * 126), { when: t }); }
      else if (r < 0.78) {
        kind = 'off';
        const held = [...e.held];
        const n = held.length && rnd() < 0.9 ? held[Math.floor(rnd() * held.length)] : 36 + Math.floor(rnd() * 48);
        e.noteOff(n, { when: t });
      } else if (r < 0.88) { kind = 'pedal'; e.sustain(rnd() < 0.5, { when: t }); }
      else if (r < 0.92) { kind = 'transpose'; e.setTranspose(Math.floor(rnd() * 13) - 6); }
      else if (r < 0.95) { kind = 'bend'; e.pitchBend(rnd() * 2 - 1, { when: t }); }
      else if (r < 0.985) {
        kind = 'song';
        pi = (pi + 1) % patches.length;
        const tok = await e.prepare(patches[pi]);
        e.commit(tok, { when: t });
      } else { kind = 'panic'; e.allNotesOff({ when: t }); }
      counts[kind] = (counts[kind] || 0) + 1;
    }
    for (const n of [...e.held]) e.noteOff(n, { when: T });
    e.sustain(false, { when: T });
    e.pitchBend(0, { when: T });
    const d = mono(await ctx.startRendering());
    await settle();
    const st = e._debugStats();
    const tailDb = db(peakAbs(d, 32000, T + TAIL - 0.5, T + TAIL));
    // node-leak check: a fresh engine with the same final patch and nothing played has the same node count
    const bctx = mkCtx(0.1, 32000);
    const base = await mkEngine(bctx);
    await use(base, patches[pi], 0);
    await bctx.startRendering();
    await settle();
    const baseNodes = base._debugStats().nodes;
    const pass = st.voices === 0 && e.sounding.size === 0 && e.pedaled.size === 0 && tailDb < -90 && st.retiring === 0 && st.nodes === baseNodes;
    return { pass, counts, stats: st, baselineNodes: baseNodes, tailPeakDb: tailDb };
  },

  async droneKeyChange() {
    const ctx = mkCtx(7.5);
    const e = await mkEngine(ctx);
    e.drone.configure({ mode: 'synth', gain: 1 }, { when: 0 });
    e.drone.setKey(0, { when: 0 });
    const noop = e.drone.setKey(0, { when: 1 }); // same key → no-op
    e.drone.setKey(7, { when: 3, fade: 3 });
    const d = mono(await ctx.startRendering());
    await settle();
    const w = minWindowDb(d, SR, 2.2, 7.4);
    const cl = clicks(d, SR, 2.5, 7.0);
    const fC = bandMag(d, SR, 1.5, 2.9, 130.81);
    const fG = bandMag(d, SR, 6.5, 7.4, 98);
    const layers = e.drone.layers.length;
    return { pass: w.min > -60 && cl.length === 0 && noop === false && layers === 1 && fC > 0 && fG > 0, minWindowDb: w.min, clicks: cl.slice(0, 3), layersAfter: layers, noop };
  },

  // DRONEPAD (D62): the web engine has no pad drone. A song's drone.instrument (the controller sends it with every
  // drone configure, null = none) is ignored: no throw, and the synth drone plays the key as without it.
  async dronePadFallback() {
    const ctx = mkCtx(3.5);
    const e = await mkEngine(ctx);
    let threw = null;
    try {
      e.drone.configure({ mode: 'synth', gain: 1, instrument: { type: 'sampler', id: 'user:sk-pad' } }, { when: 0 });
      e.drone.setKey(0, { when: 0 });
      e.drone.configure({ mode: 'synth', instrument: { type: 'synth', id: 'warm-pad' } }, { when: 1 });
      e.drone.configure({ mode: 'synth', instrument: null }, { when: 1.5 });
      e.drone.configure({ instrument: 'nonsense' }, { when: 2 });
    } catch (err) {
      threw = String(err && err.message);
    }
    const d = mono(await ctx.startRendering());
    await settle();
    const w = minWindowDb(d, SR, 2.2, 3.4);
    const fC = bandMag(d, SR, 2.2, 3.4, 130.81);
    const fCs = bandMag(d, SR, 2.2, 3.4, 138.59);
    const layers = e.drone.layers.length;
    return { pass: threw === null && e.drone.cfg.mode === 'synth' && layers === 1 && w.min > -60 && fC > 4 * fCs,
      threw, layers, minWindowDb: w.min, c3: fC, cs3: fCs };
  },

  // DRONESPEED (D63): the frozen web engine ignores drone.padSpeed (any value, with or without a pad instrument): the
  // synth drone plays on, nothing throws, and its render is the render without the key
  async dronePadSpeedIgnored() {
    const render = async (withSpeed) => {
      const ctx = mkCtx(3.5);
      const e = await mkEngine(ctx);
      let threw = null;
      try {
        const sp = (v) => (withSpeed ? { padSpeed: v } : {});
        e.drone.configure({ mode: 'synth', gain: 1, ...sp(2) }, { when: 0 });
        e.drone.setKey(0, { when: 0 });
        e.drone.configure({ mode: 'synth', instrument: { type: 'synth', id: 'warm-pad' }, ...sp(0.5) }, { when: 1 });
        e.drone.configure({ mode: 'synth', instrument: null, ...sp('fast') }, { when: 1.5 });
        e.drone.configure({ ...sp(null) }, { when: 2 });
      } catch (err) {
        threw = String(err && err.message);
      }
      const d = mono(await ctx.startRendering());
      await settle();
      return { d, threw, layers: e.drone.layers.length, mode: e.drone.cfg.mode };
    };
    const a = await render(true);
    const b = await render(false);
    let diff = 0;
    for (let i = 0; i < a.d.length; i++) diff = Math.max(diff, Math.abs(a.d[i] - b.d[i]));
    const w = minWindowDb(a.d, SR, 2.2, 3.4);
    // Chromium sums inputs in hash-set order: two renders differ by ~1e-6 (CLAUDE.md)
    return { pass: a.threw === null && a.mode === 'synth' && a.layers === 1 && w.min > -60 && diff < 1e-4,
      threw: a.threw, layers: a.layers, minWindowDb: w.min, maxDiff: diff };
  },

  async droneChordFollow() {
    const ctx = mkCtx(3.2);
    const e = await mkEngine(ctx);
    e.drone.configure({ mode: 'synth', chordFollow: true }, { when: 0 });
    e.drone.setKey(2, { when: 0 });
    const snaps = [];
    for (const n of [50, 54, 57]) e.noteOn(n, 90, { when: 0.5 });
    e.at(1.4, () => snaps.push(e.drone._debugTargets()));
    for (const n of [50, 54, 57]) e.noteOff(n, { when: 1.5 });
    e.noteOn(43, 90, { when: 1.6 }); // G2
    e.noteOn(47, 90, { when: 1.6 }); // B2
    e.noteOn(50, 90, { when: 1.6 }); // D3
    e.noteOn(79, 90, { when: 1.6 }); // melody note above the split is ignored
    e.at(3.0, () => snaps.push(e.drone._debugTargets()));
    await ctx.startRendering();
    const pcs = (fs) => (fs ? [...new Set(fs.map((f) => ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12))].sort((a, b) => a - b) : null);
    const p1 = pcs(snaps[0]);
    const p2 = pcs(snaps[1]);
    const has = (p, want) => p && want.every((x) => p.includes(x));
    // pure voicing function sanity: 1 pc → hold (null)
    const hold = followVoicing([50, 62], null);
    return { pass: has(p1, [2, 6, 9]) && has(p2, [7, 11, 2]) && !p2.includes(4) && hold === null, dChord: p1, gChord: p2 };
  },

  async bendPitch() {
    const ctx = mkCtx(2.2);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0 }, bendEnabled: true }), 2: slot('sampler', 'test-keys', { lowNote: 100 }) }, {}, { bend: { mode: 'pitch', range: 2 } }));
    e.noteOn(57, 100, { when: 0.05 });
    e.pitchBend(1, { when: 0.8 });
    e.pitchBend(0, { when: 1.5 });
    const d = mono(await ctx.startRendering());
    const f0 = peakHz(d, SR, 0.2, 0.75);
    const f1 = peakHz(d, SR, 0.9, 1.45);
    const f2 = peakHz(d, SR, 1.6, 2.15);
    const r = f1 / f0;
    const samplerIgnores = e.slots[2].inst.bend === 0; // sampler slot has bendEnabled false by default
    return { pass: Math.abs(r / 2 ** (2 / 12) - 1) < 0.005 && Math.abs(f2 / f0 - 1) < 0.005 && samplerIgnores, f0, f1, f2, samplerIgnores };
  },

  async chordReadout() {
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'soft-keys') }));
    const seen = [];
    e.addEventListener('chord', (ev) => seen.push(ev.detail.chord?.name ?? null));
    e.setKeyContext(0, false);
    for (const n of [52, 60, 67]) e.noteOn(n, 90, { when: 0.1 }); // E C G → C/E
    const c1 = e.heldChord()?.name;
    e.setKeyContext(6, false); // F# major prefers sharps
    e.noteOff(52, { when: 0.2 });
    e.noteOff(60, { when: 0.2 });
    e.noteOff(67, { when: 0.2 });
    for (const n of [61, 65, 68]) e.noteOn(n, 90, { when: 0.3 });
    const c2 = e.heldChord()?.name;
    e.noteOff(61);
    e.noteOff(65); // one note left → its name
    const c3 = e.heldChord()?.name;
    e.noteOff(68);
    const vel = [e.constructor.name, (await import('/js/engine/audio.js')).curveVelocity];
    const cv = vel[1];
    const curves = [cv(64, 'soft'), cv(64, 'normal'), cv(64, 'hard'), cv(10, 'fixed')];
    await ctx.startRendering();
    return { pass: c1 === 'C/E' && c2 === 'C#' && c3 === 'G#' && seen.at(-1) === null && curves[0] > curves[1] && curves[1] > curves[2] && Math.abs(curves[3] - 100 / 127) < 1e-9, c1, c2, c3, seen, curves };
  },

  async preloadAndLRU() {
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx, { cacheMB: 0.5 });
    const P = patch({ 0: slot('sampler', 'test-keys') });
    const loads = [];
    e.addEventListener('ready', (ev) => loads.push(ev.detail.phase));
    await e.preload([P]);
    const pinned = e.cache.pinned.size;
    const afterPreload = e.cache.entries.size;
    // v11-memory: a cap with room for the pinned set + the one mp3 sample (the 0.5 MB cap is now below the pinned set
    // alone; switchHeadroom covers a switch that doesn't fit): every unpinned, unreferenced buffer beyond is evictable
    e.cache.capBytes = e.cache.bytes + 0.6 * 1048576;
    e.cache.lowWaterBytes = e.cache.capBytes * 0.85;
    // decoding another instrument (not pinned) over the cap does not evict the pinned set
    await use(e, patch({ 0: slot('sampler', 'test-mp3') }));
    await use(e, patch({ 0: slot('synth', 'bell') })); // test-mp3 retired; its buffer becomes evictable once disposed
    const pinnedStill = [...e.cache.pinned].every((u) => e.cache.entries.has(u));
    // ci-3 (L11-5): what took the room. On the macos-14 runner test-mp3 decoded as 2 channels (dual mono missed),
    // 0.81 MB > the 0.6 MB of room, so the hard cap evicted unreferenced pins (evictedPinned) as designed
    const mp3 = [...e.cache.entries.entries()].find(([u]) => u.includes('/test-mp3/'));
    const mp3Channels = mp3 ? mp3[1].buffer.numberOfChannels : null;
    await ctx.startRendering();
    const pass = pinned === 4 && afterPreload === 4 && pinnedStill && loads.includes('preload') &&
      e.cache.decodedMB > 0;
    return { pass, pinned, afterPreload, pinnedStill, decodedMB: e.cache.decodedMB, mp3Channels,
      evictedPinned: e.cache.evictedPinned || 0 };
  },

  async droneSongChangeAndFiles() {
    const run = async (cont) => {
      const ctx = mkCtx(4);
      const e = await mkEngine(ctx);
      await use(e, patch({ 0: slot('synth', 'soft-keys') }));
      e.drone.configure({ mode: 'synth', gain: 1, fade: 1, continueAcrossSongs: cont }, { when: 0 });
      e.drone.setKey(0, { when: 0 });
      const tok = await e.prepare(patch({ 0: slot('synth', 'bell') }));
      e.commit(tok, { when: 2 });
      e.drone.setKey(0, { when: 2 }); // controller re-sends the same key after the switch
      const d = mono(await ctx.startRendering());
      return { before: db(rms(d, SR, 1.7, 1.95)), after: db(rms(d, SR, 3.5, 3.9)), min: minWindowDb(d, SR, 1.8, 3.9).min };
    };
    const keep = await run(true);
    const restart = await run(false);
    // file mapping (no media needed): minor → relative-major file when enabled
    const ctx = mkCtx(0.2);
    const e = await mkEngine(ctx);
    e.drone.attachFiles([{ name: 'Pad - C.mp3', url: 'c' }, { name: 'Ambient_Pad_-_F#m.mp3', url: 'fsm' }, { name: 'Pad E flat.mp3', url: 'eb' }, { name: 'random.mp3', url: 'x' }]);
    const map = {
      Am: e.drone._fileFor({ pc: 9, minor: true })?.url, // relative major C
      'F#m': e.drone._fileFor({ pc: 6, minor: true })?.url, // relative major A missing → F#m file
      A: e.drone._fileFor({ pc: 9, minor: false })?.url, // A major → relative minor F#m
      Eb: e.drone._fileFor({ pc: 3, minor: false })?.url,
      D: e.drone._fileFor({ pc: 2, minor: false }) ?? null,
    };
    e.drone.cfg.minorUsesRelativeMajorFile = false;
    map['Am(noRel)'] = e.drone._fileFor({ pc: 9, minor: true })?.url;
    const warns = [];
    e.addEventListener('warn', (ev) => warns.push(ev.detail.message));
    e.drone.configure({ mode: 'files' }); // offline → warns, falls back to the synth drone
    e.drone.setKey(0);
    await ctx.startRendering();
    const fellBack = e.drone.effectiveMode === 'synth' && warns.some((w) => /files mode unavailable/.test(w));
    const pass =
      keep.min > -60 && Math.abs(keep.after - keep.before) < 3 && restart.after > -60 && restart.min > -80 &&
      map.Am === 'c' && map['F#m'] === 'fsm' && map.A === 'fsm' && map.Eb === 'eb' && map.D === null && map['Am(noRel)'] === 'c' && fellBack;
    return { pass, keep, restart, map, fellBack };
  },

  async clicksStealsDelay() {
    const ctx = mkCtx(5);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'strings', { sends: { reverb: 0, delay: 0.5, chorus: 0 } }) }, { delay: { time: 0.3, feedback: 0.5 } }));
    e.sustain(true, { when: 0.05 });
    // 24 notes into a 16-voice instrument → 8 steals (20 ms fades)
    for (let i = 0; i < 24; i++) {
      e.noteOn(48 + ((i * 7) % 29), 90, { when: 0.1 + i * 0.08 });
      e.noteOff(48 + ((i * 7) % 29), { when: 0.15 + i * 0.08 });
    }
    e.setParam('fx.delay.time', 0.45, { when: 2.8 }); // > 5 % → line crossfade, not a pitch-warping glide
    e.setParam('fx.delay.time', 0.46, { when: 3.4 }); // ≤ 5 % → short glide
    e.sustain(false, { when: 4.5 });
    const d = mono(await ctx.startRendering());
    const cl = clicks(d, SR, 0.5, 4.4);
    const lines = e.fx.delay.lines.map((l) => [l.state, +l.time.toFixed(3)]);
    return { pass: cl.length === 0 && e.fx.delay.active.time === 0.46, clicks: cl.slice(0, 4), lines };
  },

  async intensityMacroAndBrightness() {
    const ctx = mkCtx(1.5);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, { modWheel: { target: 'macro.intensity', min: 0, max: 1 } }));
    e.setWheel('mod', 0, { when: 0.1 });
    e.drone.configure({ mode: 'synth', brightness: 0.8 }, { when: 0 });
    e.drone.setKey(4, { when: 0 });
    let slotW, revW, voices;
    e.at(0.5, () => {
      slotW = e.slots[1].strip.wheel.gain.value;
      revW = e.fx.reverb.wheel.gain.value;
      voices = e.drone.layers.find((l) => !l.dead)?.voices.length;
    });
    e.at(0.9, () => e.drone.setParam('brightness', 0.3, 0.9));
    let voices2;
    e.at(1.2, () => (voices2 = e.drone.layers.find((l) => !l.dead)?.voices.length));
    await ctx.startRendering();
    return { pass: Math.abs(slotW - 0.35) < 0.01 && Math.abs(revW - 0.8) < 0.01 && voices === 4 && voices2 === 3 && e.slots[1].morph === 0, slotW, revW, droneVoicesBright: voices, droneVoicesDark: voices2 };
  },

  async clickDetectorSelfTest() {
    // positive control: a 3-note pad + reverb, plus one sine hard-stopped (no fade) at its peak
    const ctx = mkCtx(3);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'warm-pad', { params: { tri: 0 }, sends: { reverb: 0.3, delay: 0, chorus: 0 } }) }));
    for (const n of [57, 60, 64]) e.noteOn(n, 90, { when: 0.05 });
    const o = new OscillatorNode(ctx, { frequency: 330 });
    const g = new GainNode(ctx, { gain: 0.08 });
    o.connect(g).connect(e.fx.sum);
    o.start(0.5);
    o.stop(0.5 + 495.25 / 330); // stops at a crest → full-amplitude step (≈ −28 dBFS under a ≈ −20 dBFS pad)
    const d = mono(await ctx.startRendering());
    const hit = clicks(d, SR, 1.0, 2.9);
    const quiet = clicks(d, SR, 1.0, 1.95);
    return { pass: hit.length >= 1 && Math.abs(hit[0].t - 2.0) < 0.02 && quiet.length === 0, hits: hit.slice(0, 3), stepDb: db(0.08 * 0.5) };
  },

  async bendModes() {
    const ctx = mkCtx(9);
    const e = await mkEngine(ctx);
    const warns = [];
    e.addEventListener('warn', (ev) => warns.push(ev.detail.message));
    await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, { bend: { mode: 'drone-swell', range: 2 } }));
    e.drone.configure({ mode: 'synth', gain: 0.3 }, { when: 0 });
    e.drone.setKey(0, { when: 0 });
    e.noteOn(64, 100, { when: 0.1 });
    let g = {};
    // v11-review-fixes R-1: a push-up is an absolute target on drone.level, a duck stays on bendGain: read the product
    const swell = () => (e.drone.level.gain.value * e.drone.bendGain.gain.value) / 0.3;
    e.pitchBend(1, { when: 1.0 });
    e.at(1.8, () => (g.swellUp = swell()));
    e.pitchBend(0, { when: 2.0 });
    e.at(2.5, () => (g.fallingSlowly = swell()));
    e.pitchBend(-1, { when: 3.0 });
    e.at(3.8, () => (g.ducked = swell()));
    e.pitchBend(0, { when: 4.0 });
    e.at(4.1, () => e.setRouting({ bend: { mode: 'tape' } }, { when: 4.1 }));
    e.at(4.2, () => e.pitchBend(-0.8, { when: 4.2 }));
    e.at(5.0, () => { g.tapeEngaged = e.fx.lofi.engaged; g.tapeDelay = e.fx.lofi.tape.delayTime.value; e.pitchBend(0, { when: 5.0 }); });
    e.at(6.3, () => { g.tapeReleased = !e.fx.lofi.engaged; e.setRouting({ bend: { mode: 'morph' } }, { when: 6.3 }); e.pitchBend(1, { when: 6.4 }); });
    e.at(7.0, () => (g.morph = e.slots[1].morph));
    const d = mono(await ctx.startRendering());
    let finite = true;
    for (const x of d) if (!Number.isFinite(x)) { finite = false; break; }
    const pass = finite && g.swellUp > 2 && g.fallingSlowly > 1.2 && Math.abs(g.ducked - 0.3) < 0.05 && g.tapeEngaged && g.tapeDelay > 0.1 && g.tapeReleased && g.morph === 1 && warns.length === 0;
    return { pass, ...g, finite, warns };
  },

  async sampler() {
    const ctx = mkCtx(6);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('sampler', 'test-keys'), 2: slot('sampler', 'test-mp3', { lowNote: 100 }) }));
    e.noteOn(60, 110, { when: 0.5 }); // loud layer, onset trim
    e.noteOff(60, { when: 1.2 });
    e.noteOn(60, 30, { when: 1.5 }); // soft layer
    e.noteOff(60, { when: 2.2 });
    e.noteOn(62, 30, { when: 2.5 }); // repitch C4 → D4
    e.noteOff(62, { when: 3.2 });
    e.noteOn(93, 30, { when: 3.5 }); // ≥ 90 ignores release
    e.noteOff(93, { when: 3.6 });
    const chainLat = chainLatencyProbe(e, 5.5);
    const d = mono(await ctx.startRendering());
    const lat = chainLat(d);
    let onset = null;
    for (let i = Math.floor(0.5 * SR); i < 0.7 * SR; i++) if (Math.abs(d[i]) > 1e-3) { onset = i / SR - 0.5 - lat; break; }
    const h1 = bandMag(d, SR, 0.6, 1.15, 3 * 261.63) / bandMag(d, SR, 0.6, 1.15, 261.63);
    const h2 = bandMag(d, SR, 1.6, 2.15, 3 * 261.63) / bandMag(d, SR, 1.6, 2.15, 261.63);
    const f = peakHz(d, SR, 2.6, 3.15);
    const fErr = f / 293.66 - 1;
    const ringing = db(rms(d, SR, 3.8, 4.1));
    // mp3 onset trim via a direct instrument
    const ctx2 = mkCtx(1.5);
    const e2 = await mkEngine(ctx2);
    await use(e2, patch({ 0: slot('sampler', 'test-mp3') }));
    e2.noteOn(60, 100, { when: 0.5 });
    const d2 = mono(await ctx2.startRendering());
    let onset2 = null;
    for (let i = Math.floor(0.5 * SR); i < 0.8 * SR; i++) if (Math.abs(d2[i]) > 1e-3) { onset2 = i / SR - 0.5 - lat; break; }
    // missing sample → warn once, instrument still plays
    const ctx3 = mkCtx(1);
    const e3 = await mkEngine(ctx3);
    const warns = [];
    e3.addEventListener('warn', (ev) => warns.push(ev.detail.message));
    await use(e3, patch({ 0: slot('sampler', 'test-missing') }));
    e3.noteOn(62, 100, { when: 0.1 });
    const d3 = mono(await ctx3.startRendering());
    const missingWarned = warns.filter((w) => /D4/.test(w)).length === 1;
    const plays = db(rms(d3, SR, 0.3, 0.8)) > -50;
    // polyphony: 32 voices for sampled instruments (pedalled piano); the 33rd+ note steals (oldest released first)
    const ctx4 = mkCtx(1.5);
    const e4 = await mkEngine(ctx4);
    await use(e4, patch({ 0: slot('sampler', 'test-keys') }));
    const inst4 = e4.slots[0].inst;
    const count = () => {
      const vs = [...inst4.alloc.voices];
      return { playing: vs.filter((v) => v.state === 'held' || v.state === 'released').length, killed: vs.filter((v) => v.state === 'killed').length };
    };
    const poly = { max: inst4.alloc.max };
    e4.sustain(true, { when: 0.05 });
    for (let i = 0; i < 40; i++) { // allocation happens at call time, so count right after each noteOn
      e4.noteOn(36 + i, 90, { when: 0.1 + i * 0.01 });
      e4.noteOff(36 + i, { when: 0.105 + i * 0.01 });
      if (i === 31) poly.at32 = count();
      if (i === 39) poly.at40 = count();
    }
    await ctx4.startRendering();
    await settle();
    const polyOk = poly.max === 32 && poly.at32.playing === 32 && poly.at32.killed === 0 && poly.at40.playing === 32 && poly.at40.killed === 8;
    const pass =
      onset !== null && onset < 0.004 && h1 > 0.4 && h2 < 0.01 && Math.abs(fErr) < 0.005 && ringing > -60 && onset2 !== null && onset2 < 0.004 && missingWarned && plays && e.cache.decodedMB > 0 && polyOk;
    return { pass, chainLatencyMs: lat * 1000, onsetMs: onset * 1000, mp3OnsetMs: onset2 * 1000, loudH3ratio: h1, softH3ratio: h2, repitchHz: f, fErr, ringingDb: ringing, missingWarned, plays, decodedMB: e.cache.decodedMB, poly };
  },

  async macrosAndWheel() {
    const ctx = mkCtx(3);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, { modWheel: { target: 'slots.1.gain', min: 0, max: 1 } }));
    const init = e.slots[1].strip.wheel.gain.value; // lastWheel initial 1.0 → no effect
    e.noteOn(60, 100, { when: 0.05 });
    e.setWheel('virtual', 0.2, { when: 0.5 });
    const ignored = e.setWheel('mod', 0.9, { when: 0.6 }) === false; // pickup: hardware far from 0.2 is ignored
    const taken = e.setWheel('mod', 0.1, { when: 0.7 }); // crossed → takes over
    e.setRouting({ modWheel: { target: 'macro.wash', min: 0, max: 1 } }, { when: 1.0 });
    e.setWheel('mod', 1, { when: 1.1 });
    const washFb = e.fx.delay.washFb;
    e.swell(true, { when: 1.5 });
    await ctx.startRendering();
    await settle();
    const swellVal = e.wheel.mod;
    return { pass: init === 1 && ignored && taken && Math.abs(washFb - 0.75) < 1e-6 && swellVal > 0.1 && swellVal < 0.3, init, ignored, taken, washFb, swellVal };
  },

  async panicAndFade() {
    const ctx = mkCtx(4);
    const e = await mkEngine(ctx);
    await use(e, patch({ 1: slot('synth', 'strings', { sends: { reverb: 0, delay: 0.5, chorus: 0 } }) }, { delay: { feedback: 0.8 } }));
    e.sustain(true, { when: 0.05 });
    e.noteOn(60, 100, { when: 0.1 });
    e.noteOff(60, { when: 0.3 });
    e.allNotesOff({ when: 1.0 });
    const cleared = e.sounding.size === 0 && e.pedaled.size === 0 && e.pedal === false;
    e.noteOn(64, 100, { when: 2.2 });
    e.fadeOutAll(1, { when: 2.5 });
    const d = mono(await ctx.startRendering());
    const before = db(rms(d, SR, 0.8, 0.95));
    const afterPanic = db(rms(d, SR, 1.5, 2.15)); // voices faded + the echoes in the 375 ms line flushed
    const afterFade = db(rms(d, SR, 3.6, 3.95));
    return { pass: cleared && before > -40 && afterPanic < -70 && afterFade < -70, cleared, beforeDb: before, afterPanicDb: afterPanic, afterFadeDb: afterFade };
  },

  async irRecipe() {
    const ctx = mkCtx(0.1);
    const rng = { s: 1, next() { this.s = (this.s * 16807) % 2147483647; return this.s / 2147483647; } };
    const ir = buildIR(ctx, rng, 2, 0.5);
    let e = 0;
    for (let c = 0; c < 2; c++) for (const x of ir.getChannelData(c)) e += x * x;
    const len = ir.duration;
    return { pass: Math.abs(e - 0.7) < 1e-3 && len > 2.6 && len < 2.7 && ir.numberOfChannels === 2, energy: e, seconds: len };
  },

  // ----- engine-core fixes (reviews/engine-core.md) — regression tests ---------------------------------------------
  /** #1: a reused instrument never keeps the previous song's params; getParam reflects the instance. */
  async paramResetOnReuse() {
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('sampler', 'test-keys', { params: { tone: 0.3 } }) })); // "Felt Piano"
    const a = e.slots[0].inst;
    await use(e, patch({ 0: slot('sampler', 'test-keys') })); // "Grand Piano": no params
    const b = e.slots[0].inst;
    const sampler = { tone: b.getParam('tone'), reported: e.getParam('slots.0.params.tone'), lpfHz: Math.round(b._toneHz()) };
    await use(e, patch({ 0: slot('sampler', 'test-keys') })); // identical params → the instance is kept
    const kept = e.slots[0].inst === b;
    await use(e, patch({ 1: slot('synth', 'warm-pad', { params: { attack: 7.2 } }) }));
    await use(e, patch({ 1: slot('synth', 'warm-pad') }));
    const synth = { attack: e.slots[1].inst.getParam('attack'), reported: e.getParam('slots.1.params.attack') };
    // a live edit between prepare (reuse planned) and commit is reset to the song's value at commit
    const tok = await e.prepare(patch({ 1: slot('synth', 'warm-pad') }));
    const inst = e.slots[1].inst;
    e.setParam('slots.1.params.attack', 5);
    const liveBefore = inst.getParam('attack');
    e.commit(tok);
    const afterCommit = { same: e.slots[1].inst === inst, attack: e.slots[1].inst.getParam('attack'), reported: e.getParam('slots.1.params.attack') };
    await ctx.startRendering();
    const pass = a !== b && sampler.tone === 1 && sampler.reported === 1 && kept && synth.attack === 1.2 && synth.reported === 1.2 && liveBefore === 5 && afterCommit.same && afterCommit.attack === 1.2 && afterCommit.reported === 1.2;
    return { pass, sampler, kept, synth, liveBefore, afterCommit };
  },

  /** #5 (+ #14): mono is summed before the catcher/ceiling → peak ≤ −0.3 dBFS; below threshold the chain is unity. */
  async monoCeilingAndMakeup() {
    const run = async (monoOn) => {
      const ctx = mkCtx(1.5);
      const e = await mkEngine(ctx);
      await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0, tone: 1 }, gain: 2 }) }, { master: { volume: 2 } }), 0);
      if (monoOn) e.setMono(true);
      for (const n of [45, 52, 57, 64]) e.noteOn(n, 127, { when: 0.05 });
      const b = await ctx.startRendering();
      let m = 0;
      for (let c = 0; c < 2; c++) m = Math.max(m, peakAbs(b.getChannelData(c), SR, 0.1, 1.5));
      return +db(m).toFixed(2);
    };
    const stereoPeak = await run(false);
    const monoPeak = await run(true);
    // unity below threshold: −20 dBFS sine injected into the sum at master 1.0 (lofi off), stereo and mono
    const unity = async (monoOn) => {
      const ctx = mkCtx(1);
      const e = await mkEngine(ctx, { lofi: false });
      await use(e, patch({}, { master: { volume: 1 } }), 0);
      if (monoOn) e.setMono(true);
      const o = new OscillatorNode(ctx, { frequency: 1000 });
      const g = new GainNode(ctx, { gain: 0.1, channelCount: 1, channelCountMode: 'explicit' });
      o.connect(g).connect(e.fx.sum);
      o.start(0);
      const b = await ctx.startRendering();
      return { outDb: +db(rms(b.getChannelData(0), SR, 0.5, 1)).toFixed(3), makeupDb: +db(e.fx.compMakeup).toFixed(2) };
    };
    const st = await unity(false);
    const mo = await unity(true);
    const inDb = db(0.1 / Math.SQRT2);
    const pass = stereoPeak <= -0.3 && monoPeak <= -0.3 && Math.abs(st.outDb - inDb) < 0.05 && Math.abs(mo.outDb - (inDb + 3.01)) < 0.05 && st.makeupDb > 0.5;
    return { pass, stereoPeakDbFS: stereoPeak, monoPeakDbFS: monoPeak, inDb: +inDb.toFixed(3), stereoOutDb: st.outDb, monoOutDb: mo.outDb, compMakeupCancelledDb: st.makeupDb };
  },

  /** #7: predelay changes (commit and live knob) never ramp a live delay line → the reverb input keeps its pitch. */
  async predelayNoWarp() {
    const ctx = mkCtx(2.4);
    const e = await mkEngine(ctx);
    const mk = (pd) => patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0, tone: 1 }, sends: { reverb: 1, delay: 0, chorus: 0 } }) }, { reverb: { size: 0.5, predelay: pd }, master: { volume: 0 } });
    await use(e, mk(0.04), 0);
    // tap the convolver input: both predelay lines (post line gain) of the unit
    const probe = new GainNode(ctx);
    for (const u of e.fx.reverb.units.values()) for (const g of u.pg) g.connect(probe);
    probe.connect(ctx.destination);
    e.noteOn(69, 120, { when: 0.05 }); // 440 Hz held across the switch
    const tok = await e.prepare(mk(0.015)); // next song: same IR, predelay 40 → 15 ms
    e.at(1.0, (t) => e.commit(tok, { when: t }));
    e.at(1.3, (t) => e.setParam('fx.reverb.predelay', 0.1, { when: t })); // live knob while the crossfade runs
    const b = await ctx.startRendering();
    const d = b.getChannelData(0);
    const bad = [];
    // instantaneous frequency from zero crossings in 20 ms windows (resolution 25 Hz); the old ramped DelayNode
    // read the input at 700–750 Hz for ~20 ms after the commit
    for (let w = 0.9; w < 2.28; w += 0.01) {
      let zc = 0;
      for (let i = Math.floor(w * SR) + 1; i < Math.floor((w + 0.02) * SR); i++) if (d[i - 1] < 0 !== d[i] < 0) zc++;
      if (Math.abs(zc * 25 - 440) > 40) bad.push([+w.toFixed(2), zc * 25]);
    }
    const u = e.fx.reverb.active;
    const cl = clicks(d, SR, 0.9, 2.3);
    const pass = bad.length === 0 && cl.length === 0 && Math.abs(u.pdV[u.cur] - 0.1) < 1e-9 && e.fx.reverb.units.size === 1;
    return { pass, offPitchWindows: bad.slice(0, 6), clicks: cl.slice(0, 3), activePredelay: u.pdV[u.cur] };
  },

  /** #8: lofi engage/bypass produces no step (second-difference spikes) on a steady sine. */
  async lofiEngageNoClick() {
    const run = async (events) => {
      const ctx = mkCtx(2);
      const e = await mkEngine(ctx);
      await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0, tone: 1 } }) }, { lofi: { amount: 0, crackle: 0, wow: 0, flutter: 0, saturation: 0, bits: 0 } }), 0);
      e.noteOn(57, 120, { when: 0.1 });
      for (const [t, v] of events) e.at(t, (tt) => e.setParam('fx.lofi.amount', v, { when: tt }));
      const d = (await ctx.startRendering()).getChannelData(0);
      const d2 = (i) => Math.abs(d[i] - 2 * d[i - 1] + d[i - 2]);
      let base = 0;
      for (let i = Math.floor(0.5 * SR); i < Math.floor(0.95 * SR); i++) base = Math.max(base, d2(i));
      let mx = 0;
      let spikes = 0;
      for (let i = Math.floor(0.99 * SR); i < Math.floor(1.3 * SR); i++) {
        const v = d2(i);
        mx = Math.max(mx, v);
        if (v > 0.002) spikes++;
      }
      return { spikes, steadyD2: +base.toFixed(5), eventD2: +mx.toFixed(5) };
    };
    const engage = await run([[1.0, 0.3]]);
    const engageBypass12 = await run([[1.0, 0.3], [1.012, 0]]);
    const engageBypass40 = await run([[1.0, 0.3], [1.04, 0]]);
    const pass = [engage, engageBypass12, engageBypass40].every((r) => r.spikes === 0 && r.eventD2 < 5 * r.steadyD2);
    return { pass, engage, engageBypass12, engageBypass40 };
  },

  /** #9: a stream of tape-bend messages (varying depth, every 3 ms, events landing 3 ms after they're read) is click-free. */
  async tapeBendStream() {
    const run = async (lag, step) => {
      const ctx = mkCtx(2);
      const e = await mkEngine(ctx);
      await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0, tone: 1 } }) }, { lofi: { amount: 0.001, crackle: 0, wow: 0, flutter: 0, saturation: 0 } }, { bend: { mode: 'tape', range: 2 } }), 0);
      e.noteOn(57, 120, { when: 0.05 });
      const n = Math.round(0.6 / step);
      for (let k = 0; k < n; k++) e.at(0.8 + k * step, (T) => e.pitchBend(-(0.2 + (0.6 * k) / n), { when: T + lag }));
      e.at(0.8 + n * step + 0.1, (T) => e.pitchBend(0, { when: T }));
      const d = (await ctx.startRendering()).getChannelData(0);
      const d2 = (i) => Math.abs(d[i] - 2 * d[i - 1] + d[i - 2]);
      let base = 0;
      for (let i = Math.floor(0.3 * SR); i < Math.floor(0.79 * SR); i++) base = Math.max(base, d2(i));
      let spikes = 0;
      let mx = 0;
      for (let i = Math.floor(0.8 * SR); i < Math.floor(1.9 * SR); i++) {
        const v = d2(i);
        mx = Math.max(mx, v);
        if (v > 10 * base) spikes++;
      }
      return { spikes, baseD2: +base.toFixed(5), maxD2: +mx.toFixed(5) };
    };
    const lag3ms_every3ms = await run(0.003, 0.003);
    const lag3ms_every12ms = await run(0.003, 0.012);
    const pass = lag3ms_every3ms.spikes === 0 && lag3ms_every12ms.spikes === 0;
    return { pass, lag3ms_every3ms, lag3ms_every12ms };
  },

  /** #11: a freshly committed strip starts at the current wheel factor (wheel 0 → silent first note, no blip). */
  async freshStripWheel() {
    const ctx = mkCtx(2);
    const e = await mkEngine(ctx);
    const routing = { modWheel: { target: 'slots.0.gain', min: 0, max: 1 } };
    await use(e, patch({ 0: slot('synth', 'bell') }, {}, routing), 0);
    e.setWheel('mod', 0, { when: 0 });
    const tok = await e.prepare(patch({ 0: slot('synth', 'soft-keys') }, {}, routing));
    e.at(1.0, (t) => {
      e.commit(tok, { when: t });
      e.noteOn(72, 110, { when: t });
    });
    const d = mono(await ctx.startRendering());
    const first100 = db(rms(d, SR, 1.0, 1.1));
    return { pass: first100 < -90, first100msDb: first100 };
  },

  /** #12: neighbour preloads add pins (union); 'replace' and unpin are explicit. */
  async pinsUnion() {
    const ctx = mkCtx(0.3);
    const e = await mkEngine(ctx, { cacheMB: 0.5 });
    const K = patch({ 0: slot('sampler', 'test-keys') });
    const M = patch({ 0: slot('sampler', 'test-mp3') });
    await e.preload([K], { pin: 'replace' }); // setlist
    const setlist = [...e.cache.pinned];
    await e.preload([M]); // neighbours (controller default call)
    const afterNeighbour = e.cache.pinned.size;
    const setlistStillPinned = setlist.every((u) => e.cache.pinned.has(u) && e.cache.entries.has(u));
    await e.preload([M], { pin: 'replace' });
    const afterReplace = e.cache.pinned.size;
    e.cache.unpin([...e.cache.pinned]);
    const afterUnpin = e.cache.pinned.size;
    await ctx.startRendering();
    const pass = setlist.length === 4 && afterNeighbour === 5 && setlistStillPinned && afterReplace === 1 && afterUnpin === 0;
    return { pass, setlist: setlist.length, afterNeighbour, setlistStillPinned, afterReplace, afterUnpin };
  },

  /**
   * morning-prep (integration-2 round 2 #3): with every song pinned the LRU cap can't be enforced; once the pins
   * are limited (controller: current ± neighbours) the unpinned songs are evicted. Also: pinnedMB / capMB in
   * _debugStats, sizes remembered after eviction (estimatePreloadMB exact), eviction down to the 85 % low-water mark.
   */
  async pinsLimitedEvict() {
    const ctx = mkCtx(0.3);
    const e = await mkEngine(ctx, { cacheMB: 100 });
    const K = patch({ 0: slot('sampler', 'test-keys') });
    const M = patch({ 0: slot('sampler', 'test-mp3') });
    await e.preload([K], { pin: 'replace' });
    const bytesK = e.cache.bytes;
    const urlsK = [...e.cache.entries.keys()];
    await e.preload([M], { pin: 'none' });
    const bytesM = e.cache.bytes - bytesK;
    const urlsM = [...e.cache.entries.keys()].filter((u) => !urlsK.includes(u));
    const est = await e.estimatePreloadMB([K, M, K]); // shared songs counted once
    const estOk = est.exact && Math.abs(est.mb * 1048576 - (bytesK + bytesM)) < 1 && est.capMB === 100;
    const pinnedOnlyK = e.cache.pinnedBytes === bytesK;
    const st = e._debugStats();
    const statsOk = 'pinnedMB' in st && st.capMB === 100 && st.pinnedMB <= st.decodedMB;
    // everything pinned (the old whole-library pin) and a cap below the total: nothing can go
    await e.preload([K, M], { pin: 'replace' });
    e.cache.capBytes = bytesK + bytesM / 2;
    e.cache.lowWaterBytes = e.cache.capBytes * 0.85;
    e.cache._evict();
    const overCapWhilePinned = e.cache.bytes === bytesK + bytesM;
    // pins limited to M (the song "around the current one"): K is unpinned, unreferenced → evicted LRU-first down
    // to the low-water mark (not all of it)
    await e.preload([M], { pin: 'replace' });
    const kLeft = urlsK.filter((u) => e.cache.entries.has(u)).length;
    const underCap = e.cache.bytes <= e.cache.lowWaterBytes;
    // a cap M alone fills: every unpinned buffer goes, the pinned one stays
    e.cache.capBytes = bytesM;
    e.cache.lowWaterBytes = bytesM * 0.85;
    e.cache._evict();
    const kEvicted = urlsK.every((u) => !e.cache.entries.has(u)) && e.cache.bytes === bytesM;
    const mKept = urlsM.every((u) => e.cache.entries.has(u));
    const sizesKept = e.cache.estimateBytes(urlsK).unknown === 0 && Math.abs(e.cache.estimateBytes(urlsK).bytes - bytesK) < 1;
    await ctx.startRendering();
    const pass = urlsK.length === 4 && urlsM.length >= 1 && bytesM > 0 && estOk && pinnedOnlyK && statsOk &&
      overCapWhilePinned && kLeft > 0 && kLeft < 4 && underCap && kEvicted && mKept && sizesKept;
    return { pass, bytesK, bytesM, est, pinnedOnlyK, statsOk, overCapWhilePinned, kLeft, underCap, kEvicted, mKept, sizesKept };
  },

  /**
   * v11-memory (switch headroom): a switch whose new song doesn't fit next to the pinned window keeps decodedMB ≤ the
   * cap: the pinned buffers of other songs give way (LRU, just enough; their pins stay), the incoming song's and the
   * playing song's never do, and a referenced buffer never goes (gapless). Once the old song's buffers are released,
   * _rewarmPins decodes the evicted pinned samples again. Before any prepare (protect null) pins stay absolute.
   */
  async switchHeadroom() {
    const ctx = mkCtx(0.3);
    const e = await mkEngine(ctx, { cacheMB: 100 });
    const K = patch({ 0: slot('sampler', 'test-keys') });
    const M = patch({ 0: slot('sampler', 'test-mp3') });
    await e.preload([M], { pin: 'none' });
    const bytesM = e.cache.bytes;
    e.cache.invalidate([...e.cache.entries.keys()]); // M's size is known now, its buffer gone
    await e.preload([K], { pin: 'replace' });
    const bytesK = e.cache.bytes;
    const keysK = [...e.cache.pinned];
    const protectBefore = e.cache.protect;
    e.cache.capBytes = bytesK + bytesM / 2; // K pinned + M can't both fit
    e.cache.lowWaterBytes = e.cache.capBytes * 0.85;
    let peak = 0;
    const acq = e.cache.acquire.bind(e.cache);
    e.cache.acquire = async (...a) => {
      const b = await acq(...a);
      peak = Math.max(peak, e.cache.bytes);
      return b;
    };
    await use(e, M); // M decodes while K is pinned
    const mKey = [...e.cache.entries.keys()].find((k) => !keysK.includes(k));
    const underCap = peak <= e.cache.capBytes && e.cache.bytes <= e.cache.capBytes;
    const kEvicted = keysK.filter((k) => !e.cache.entries.has(k)).length;
    const pinsKept = keysK.every((k) => e.cache.pinned.has(k));
    // the switch away from M: M retires (its buffer is referenced while it may still sound), then is released
    await use(e, patch({ 0: slot('synth', 'bell') }));
    const mHeldWhileRetiring = !!mKey && e.cache.entries.has(mKey) && e.retiring.length === 1;
    for (const sc of e.retiring) e._disposeChannel(sc);
    e.retiring = [];
    await e._rewarmPins();
    const kBack = keysK.every((k) => e.cache.entries.has(k));
    const st = e._debugStats();
    await ctx.startRendering();
    const pass = protectBefore === null && bytesM > 0 && underCap && kEvicted >= 1 && pinsKept && mHeldWhileRetiring &&
      kBack && e.cache.bytes <= e.cache.capBytes && 'referencedMB' in st;
    return { pass, bytesK, bytesM, capMB: e.cache.capBytes / 1048576, peakMB: peak / 1048576, kEvicted, pinsKept,
      mHeldWhileRetiring, kBack, rewarmed: e.rewarmed, referencedMB: st.referencedMB };
  },

  /**
   * v11-memory: a stereo file with identical channels is kept as one channel (half the bytes), and the voice up-mixes
   * it, so a note renders exactly as from the two-channel buffer: fixture (dual-mono WAV) and a real Musyng Kite
   * music-box sample, dry and through the strip (pan, width, reverb send), against the same buffer as a stereo copy.
   */
  async dualMonoIdentity() {
    const { processSample } = await import('/js/engine/sampler.js');
    const out = {};
    let worst = 0;
    for (const [name, manifestUrl, id, note] of [['fixture', MANIFEST, 'test-keys', 60],
      ['music-box', '/samples/manifest.json', 'music-box', 72]]) {
      const render = async (stereo) => {
        const ctx = mkCtx(2.5);
        const e = await mkEngine(ctx, { manifestUrl });
        const sends = { reverb: 0.3, delay: 0, chorus: 0 };
        await use(e, patch({ 0: slot('sampler', id, { pan: 0.3, width: 0.7, sends }) }, { reverb: { size: 0.3 } }));
        const inst = e.slots[0].inst;
        let ch = 0;
        for (const L of inst.layers) {
          for (const smp of L.samples) {
            ch = Math.max(ch, smp.buffer.numberOfChannels);
            if (!stereo) continue;
            const b = smp.buffer;
            const s2 = new AudioBuffer({ numberOfChannels: 2, length: b.length, sampleRate: b.sampleRate });
            const d = new Float32Array(b.length);
            b.copyFromChannel(d, 0);
            s2.copyToChannel(d, 0);
            s2.copyToChannel(d, 1);
            smp.buffer = s2;
          }
        }
        e.noteOn(note, 100, { when: 0.1 });
        e.noteOn(note + 7, 60, { when: 0.3 });
        e.noteOff(note, { when: 1.2 });
        e.noteOff(note + 7, { when: 1.4 });
        const r = await ctx.startRendering();
        return { L: r.getChannelData(0), R: r.getChannelData(1), ch };
      };
      const a = await render(false);
      const b = await render(true);
      let m = 0;
      let pk = 0;
      for (let i = 0; i < a.L.length; i++) {
        m = Math.max(m, Math.abs(a.L[i] - b.L[i]), Math.abs(a.R[i] - b.R[i]));
        pk = Math.max(pk, Math.abs(b.L[i]));
      }
      worst = Math.max(worst, m);
      out[name] = { monoChannels: a.ch, maxDiff: m, peak: +pk.toFixed(3) };
    }
    // processSample: a real stereo file stays stereo, a dual-mono one becomes one channel
    const ctx = mkCtx(0.1);
    const raw = await ctx.decodeAudioData(await (await fetch('/samples/vibes/C4.mp3')).arrayBuffer());
    const vib = processSample(raw, 60);
    // ci-3: what this platform's decoder makes of two dual-mono MP3s (exactly 0 on Linux; the macos-14 runner's
    // Chromium differs in the last bits, which kept them stereo before the tolerance)
    const decodedLR = {};
    for (const [k, url] of [['test-mp3', '/__fixtures/test-mp3/C4.mp3'], ['music-box', '/samples/music-box/C5.mp3']]) {
      const b = processSample(await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer()), 60);
      decodedLR[k] = { ch: b.numberOfChannels, lrDiff: b._lrDiff };
    }
    // ci-3: a synthetic dual-mono pair whose R differs from L by ±1 16-bit LSB (decoder noise) is one channel, holding
    // L exactly; the same tone with a side at −40 dB re peak (a quiet real stereo image) stays two channels
    const n = 22050;
    const pair = (side) => {
      const b = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: SR });
      const L = new Float32Array(n);
      const R = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        L[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR) * Math.exp(-i / n);
        R[i] = L[i] + side(i);
      }
      b.copyToChannel(L, 0);
      b.copyToChannel(R, 1);
      return { b, L };
    };
    const noisy = pair((i) => ((i * 7919) % 3 - 1) / 32768);
    const pNoisy = processSample(noisy.b, 60);
    const kept = new Float32Array(pNoisy.length);
    pNoisy.copyFromChannel(kept, 0);
    const off = Math.round(pNoisy._onsetTrim * SR);
    const fi = Math.round(0.002 * SR);
    let keptDiff = 0;
    for (let i = fi; i < kept.length; i++) keptDiff = Math.max(keptDiff, Math.abs(kept[i] - noisy.L[off + i]));
    const pSide = processSample(pair((i) => 0.005 * Math.sin((2 * Math.PI * 660 * i) / SR)).b, 60);
    const synthetic = { lsbNoiseChannels: pNoisy.numberOfChannels, keptDiff, sideChannels: pSide.numberOfChannels };
    const pass = out.fixture.monoChannels === 1 && out['music-box'].monoChannels === 1 && worst <= 1e-6 &&
      out['music-box'].peak > 0.01 && vib.numberOfChannels === 2 && vib._dualMono === false &&
      decodedLR['test-mp3'].ch === 1 && decodedLR['music-box'].ch === 1 &&
      synthetic.lsbNoiseChannels === 1 && keptDiff === 0 && synthetic.sideChannels === 2;
    return { pass, ...out, vibesChannels: vib.numberOfChannels, decodedLR, synthetic };
  },

  /**
   * v11-memory: once the engine names the songs around the current one (retainReverb), idle reverb units for other
   * spaces are dropped (a ConvolverNode holds ≈ 13 MB per second of IR in Chromium) and warm() skips them; the
   * active unit, a staged one and the current song's own spaces stay.
   */
  async reverbRetain() {
    const ctx = mkCtx(0.3);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'bell') }, { reverb: { size: 0.3 } }));
    const R = e.fx.reverb;
    for (const sz of [0.2, 0.5, 0.7, 0.9]) R._unitSync(sz, 0.5); // the old pool: idle units of earlier songs
    const before = R.units.size;
    const activeKey = R.active.key;
    const keep = R.irKey(0.5, 0.5);
    const ok = e.retainReverb([patch({}, { reverb: { size: 0.5, damp: 0.5 } })]);
    const after = [...R.units.keys()];
    const warmSkipped = (await R.warm(0.9, 0.5)) === null && !R.units.has(R.irKey(0.9, 0.5));
    await ctx.startRendering();
    const pass = ok && before === 5 && after.length === 2 && after.includes(activeKey) && after.includes(keep) &&
      warmSkipped && e._debugStats().reverbUnits === 2;
    return { pass, before, after };
  },

  /** #13: public calls before start() never throw; stored values apply once started. */
  async beforeStartNoThrow() {
    const ctx = mkCtx(0.5);
    const e = new AudioEngine({ context: ctx, seed: 7, manifestUrl: MANIFEST, instrumentModules: false });
    const warns = [];
    e.addEventListener('warn', (ev) => warns.push(ev.detail.message));
    const calls = {
      setWheel: () => e.setWheel('mod', 0.25),
      modWheel: () => e.modWheel(0.25),
      expression: () => e.expression(0.5),
      volumeCC: () => e.volumeCC(0.8),
      pitchBend: () => e.pitchBend(0.5),
      swell: () => e.swell(true),
      slotParam: () => e.setParam('slots.0.params.tone', 0.5),
      reverbSize: () => e.setParam('fx.reverb.size', 0.7),
      master: () => e.setParam('master.volume', 0.3),
      drone: () => e.setParam('drone.gain', 0.5),
      droneGet: () => e.getParam('drone.gain'),
      tempo: () => e.setTempo(90),
      routing: () => e.setRouting({ bend: { mode: 'drone-swell' } }),
      keyCtx: () => e.setKeyContext(2),
      mono: () => e.setMono(false),
      noteOn: () => e.noteOn(60, 100),
      noteOff: () => e.noteOff(60),
      sustain: () => e.sustain(true),
      panic: () => e.allNotesOff(),
      fade: () => e.fadeOutAll(1),
      at: () => e.at(0.1, () => {}),
      transpose: () => e.setTranspose(2),
      chord: () => e.heldChord(),
      list: () => e.listInstruments(),
    };
    const threw = [];
    for (const [k, f] of Object.entries(calls)) {
      try {
        f();
      } catch (err) {
        threw.push(`${k}: ${err.message}`);
      }
    }
    await e.start();
    const applied = { wheel: e.wheel.mod, tempo: e.tempo, delayTempo: e.fx.delay.tempo, size: e.getParam('fx.reverb.size') };
    await ctx.startRendering();
    applied.master = +e.fx.master.gain.value.toFixed(3); // automation values are readable after rendering
    const pass = threw.length === 0 && applied.wheel === 0.25 && applied.tempo === 90 && applied.delayTempo === 90 && applied.size === 0.7 && applied.master === 0.3;
    return { pass, threw, applied, warns };
  },

  /** #15: the lofi wet chain has 12 dB of headroom (a +6 dBFS sum is not clamped at ±1 inside lofi). */
  async lofiHeadroom() {
    const ctx = mkCtx(1);
    const e = await mkEngine(ctx);
    await use(e, patch({}, { lofi: { amount: 0.001, crackle: 0, wow: 0, flutter: 0, saturation: 0, bits: 0 }, master: { volume: 0.25 } }), 0);
    const o = new OscillatorNode(ctx, { frequency: 440 });
    const g = new GainNode(ctx, { gain: 2 }); // +6 dBFS into the sum
    o.connect(g).connect(e.fx.sum);
    o.start(0);
    const d = (await ctx.startRendering()).getChannelData(0);
    const pk = peakAbs(d, SR, 0.5, 1);
    return { pass: e.fx.lofi.engaged && pk > 0.45 && pk < 0.55, engaged: e.fx.lofi.engaged, outPeak: +pk.toFixed(3), expected: 0.5, clampedWouldBe: 0.25 };
  },

  /** #16: drone key changes reuse two drone-osc instruments instead of constructing one per change. */
  async droneInstrumentReuse() {
    const ctx = mkCtx(11);
    const e = await mkEngine(ctx);
    let creates = 0;
    const oc = e.registry.create.bind(e.registry);
    e.registry.create = (...a) => {
      if (a[2]?.id === 'drone-osc') creates++;
      return oc(...a);
    };
    e.drone.configure({ mode: 'synth', gain: 1, fade: 1 }, { when: 0 });
    e.drone.setKey(0, { when: 0 });
    const ms = [];
    [7, 2, 9, 4].forEach((k, i) =>
      e.at(2 + i * 2, (tt) => {
        const t0 = performance.now();
        e.drone.setKey(k, { when: tt });
        ms.push(+(performance.now() - t0).toFixed(2));
      }),
    );
    const d = mono(await ctx.startRendering());
    const w = minWindowDb(d, SR, 1.2, 10.9);
    const fE = bandMag(d, SR, 9.8, 10.9, 82.41 * 2);
    return { pass: creates === 2 && w.min > -60 && fE > 0, drone_osc_creates: creates, keyChanges: 5, setKeyMs: ms, minWindowDb: w.min };
  },

  /** #17: transient sample-fetch failures are retried (≤ 2), a hung fetch times out, a 404 is not retried. */
  async sampleRetry() {
    const { BufferCache } = await import('/js/engine/sampler.js');
    const ctx = mkCtx(0.1);
    const real = '/__fixtures/test-keys/soft/C4.wav';
    const orig = window.fetch;
    const log = [];
    let flaky = 0;
    window.fetch = (u, o) => {
      const s = String(u);
      log.push(s);
      if (s.includes('flaky')) return ++flaky === 1 ? Promise.reject(new TypeError('Failed to fetch')) : orig(real, o);
      if (s.includes('hang'))
        return new Promise((_, rej) => o?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
      if (s.includes('gone')) return Promise.resolve(new Response('nope', { status: 404 }));
      return orig(u, o);
    };
    const warns = [];
    const c = new BufferCache({ warn: (m) => warns.push(m), fetchTimeoutMs: 150, retryDelayMs: 10 });
    let res;
    try {
      const t0 = performance.now();
      const a = await c.acquire('/x/flaky.wav', ctx, 60, null);
      const b = await c.acquire('/x/hang.wav', ctx, 60, null);
      const hangMs = performance.now() - t0;
      const g = await c.acquire('/x/gone.wav', ctx, 60, null);
      res = {
        flakyOk: !!a,
        flakyAttempts: log.filter((x) => x.includes('flaky')).length,
        hangNull: b === null,
        hangAttempts: log.filter((x) => x.includes('hang')).length,
        hangMs: Math.round(hangMs),
        goneAttempts: log.filter((x) => x.includes('gone')).length,
        goneNull: g === null,
        warns: warns.length,
      };
    } finally {
      window.fetch = orig;
    }
    const pass = res.flakyOk && res.flakyAttempts === 2 && res.hangNull && res.hangAttempts === 3 && res.hangMs < 3000 && res.goneAttempts === 1 && res.goneNull && res.warns === 2;
    return { pass, ...res };
  },

  /** #10/#11: gain-trims.json is wired (synth/organ output trim, droneTrim on the drone synth bus), manifest gainTrim is dB, hidden patches are not listed. */
  async gainTrimsAndRegistry() {
    const trims = await (await fetch('/js/engine/gain-trims.json')).json();
    const ctx = mkCtx(1);
    const e = await mkEngine(ctx, { instrumentModules: true });
    const { normalizeManifest } = await import('/js/engine/sampler.js');
    const [def6] = normalizeManifest({ instruments: [{ id: 'trim6', name: 'Trim 6', category: 'piano', ext: 'wav', gainTrim: 6, layers: [{ vel: [0, 127], dir: 'test-keys/soft', notes: ['C4'] }] }] }, MANIFEST);
    e.registry.samplers.set('trim6', def6);
    await use(e, patch({ 0: slot('synth', 'warm-pad'), 1: slot('organ', 'church'), 2: slot('sampler', 'trim6'), 3: slot('sampler', 'test-keys') }));
    const near = (a, b) => Math.abs(a - b) < 1e-4;
    const lin = (x) => Math.pow(10, x / 20);
    const [s0, s1, s2, s3] = e.slots.map((x) => x.inst);
    const r = {
      registryGainTrims: typeof e.registry.gainTrims === 'object' && near(e.registry.gainTrims.droneTrim, trims.droneTrim),
      synth: [s0.trimDb, trims.synth['warm-pad'], +s0.output.gain.value.toFixed(4)],
      organ: [s1.trimDb, trims.organ.church, +s1.output.gain.value.toFixed(4)],
      samplerTrimDb: def6.gainTrimDb,
      samplerOut: [+s2.output.gain.value.toFixed(4), +s3.output.gain.value.toFixed(4)],
    };
    const list = e.listInstruments();
    const ids = list.map((x) => `${x.ref.type}:${x.ref.id}`);
    let extra = [];
    try {
      extra = (await import('/js/engine/synth-extra.js')).PATCHES || [];
    } catch {}
    const extraListed = extra.filter((p) => !p.hidden).every((p) => list.some((x) => x.ref.type === 'synth' && x.ref.id === p.id && x.group === p.group));
    const droneOscHidden = !ids.includes('synth:drone-osc') && e.registry.paramsFor({ type: 'synth', id: 'drone-osc' }).length > 0;
    await ctx.startRendering();
    r.droneBus = +e.drone.synthBus.gain.value.toFixed(4);
    const pass =
      r.registryGainTrims && near(r.synth[0], r.synth[1]) && near(r.synth[2], lin(r.synth[1])) && near(r.organ[0], r.organ[1]) && near(r.organ[2], lin(r.organ[1])) &&
      r.samplerTrimDb === 6 && near(r.samplerOut[0], lin(6)) && near(r.samplerOut[1], 1) && near(r.droneBus, lin(trims.droneTrim)) && droneOscHidden && extraListed;
    return { pass, ...r, droneOscHidden, extraPatches: extra.length, extraListed, groups: [...new Set(list.map((x) => x.group))] };
  },

  /** #12 (instruments contract): sc.morph starts at 0 and the current morph is sent to a fresh instrument at commit. */
  async morphAtCommit() {
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx);
    const calls = [];
    const oc = e.registry.create.bind(e.registry);
    e.registry.create = (...a) => {
      const inst = oc(...a);
      const m = inst.morph.bind(inst);
      inst.morph = (x, t) => {
        calls.push([a[2].id, x]);
        return m(x, t);
      };
      return inst;
    };
    await use(e, patch({ 0: slot('synth', 'bell') }));
    const plain = { morph: e.slots[0].morph, calls: calls.filter((c) => c[0] === 'bell') };
    e.setRouting({ modWheel: { target: 'macro.intensity', min: 0, max: 1 } });
    e.setWheel('mod', 0.4);
    await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, { modWheel: { target: 'macro.intensity', min: 0, max: 1 } }));
    const pad = { morph: e.slots[1].morph, calls: calls.filter((c) => c[0] === 'warm-pad') };
    await ctx.startRendering();
    const pass = plain.morph === 0 && plain.calls.length === 1 && plain.calls[0][1] === 0 && Math.abs(pad.morph - 0.4) < 1e-9 && pad.calls.length >= 1 && Math.abs(pad.calls[0][1] - 0.4) < 1e-9;
    return { pass, plain, pad };
  },

  /** Real synth.js / organ.js through the registry (if engine-instruments has delivered them). Soft. */
  async realInstrumentsSmoke() {
    const ctx = mkCtx(0.2);
    const e = await mkEngine(ctx, { instrumentModules: true });
    const list = e.listInstruments();
    const warns = [];
    const out = [];
    for (const it of list.filter((x) => x.ref.type !== 'sampler')) {
      const c = mkCtx(1.2);
      const en = await mkEngine(c, { instrumentModules: true });
      en.addEventListener('warn', (ev) => warns.push(ev.detail.message));
      await use(en, patch({ 0: slot(it.ref.type, it.ref.id) }));
      const fallback = !!en.slots[0].inst.isFallback;
      const inst = en.slots[0].inst;
      const rightPatch = (inst.patchId ?? inst.presetId ?? inst.id ?? inst.meta?.id) === it.ref.id;
      en.noteOn(60, 100, { when: 0.05 });
      en.noteOn(64, 100, { when: 0.05 });
      en.noteOff(60, { when: 0.8 });
      en.noteOff(64, { when: 0.8 });
      const d = mono(await c.startRendering());
      let finite = true;
      for (const x of d) if (!Number.isFinite(x)) { finite = false; break; }
      out.push({ id: `${it.ref.type}:${it.ref.id}`, fallback, rightPatch, levelDb: +db(rms(d, SR, 0.3, 0.8)).toFixed(1), finite });
    }
    await ctx.startRendering();
    // the drone on the real drone-osc: key change C → G stays continuous
    const dc = mkCtx(7.5);
    const de = await mkEngine(dc, { instrumentModules: true });
    de.drone.configure({ mode: 'synth', gain: 1, movement: 0.5, brightness: 0.7 }, { when: 0 });
    de.drone.setKey(0, { when: 0 });
    de.drone.setKey(7, { when: 3, fade: 3 });
    const dd = mono(await dc.startRendering());
    // saw resets trip the first-difference detector even on a steady drone, so compare rates: the crossfade window
    // must not flag more often than the steady state before it
    const steady = clicks(dd, SR, 0.6, 2.9).length / 2.3;
    const during = clicks(dd, SR, 3.0, 6.5).length / 3.5;
    const drone = { minWindowDb: +minWindowDb(dd, SR, 2.6, 7.4).min.toFixed(1), steadyFlagsPerSec: +steady.toFixed(2), crossfadeFlagsPerSec: +during.toFixed(2), fallback: !!de.drone.layers[0]?.inst.isFallback };
    drone.ok = drone.minWindowDb > -60 && during <= 2 * steady + 1 && !drone.fallback;
    const groups = [...new Set(list.map((x) => x.group))];
    return { pass: out.every((o) => o.finite && o.rightPatch && o.levelDb > -60) && drone.ok, soft: true, drone, groups, instruments: out, warns: [...new Set(warns)] };
  },

  // ----- engine-3 -------------------------------------------------------------------------------------------------
  /** engine-3 #1: every lowpass/highpass the engine builds is Butterworth (Web Audio Q is dB): −3.01 dB at fc, no peak. */
  async filterQButterworth() {
    const ctx = mkCtx(0.3);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('sampler', 'test-keys', { params: { tone: 0.5 } }), 1: slot('sampler', 'test-mp3'), 2: slot('synth', 'warm-pad') }));
    const N = 600;
    const freqs = new Float32Array(N);
    for (let i = 0; i < N; i++) freqs[i] = 20 * Math.pow(1000, i / (N - 1)); // 20 Hz – 20 kHz
    /** cascade response (dB) of `nodes` at `freqs` (+ f) */
    const resp = (nodes, f) => {
      const fr = f ? new Float32Array([f]) : freqs;
      const tot = new Float64Array(fr.length);
      const m = new Float32Array(fr.length);
      const ph = new Float32Array(fr.length);
      for (const n of nodes) {
        n.getFrequencyResponse(fr, m, ph);
        for (let i = 0; i < fr.length; i++) tot[i] += 20 * Math.log10(m[i]);
      }
      return tot;
    };
    const check = (label, nodes, fc = nodes[0].frequency.value) => {
      const at = resp(nodes, fc)[0];
      const all = resp(nodes);
      let peak = -Infinity;
      for (const v of all) peak = Math.max(peak, v);
      return { label, fc: Math.round(fc), atFcDb: +at.toFixed(2), peakDb: +peak.toFixed(3), ok: Math.abs(at + 3.01) < 0.05 && peak < 0.02 };
    };
    const F = e.fx;
    const tone = e.slots[0].inst.tone;
    const v = e.slots[1].inst.noteOn(60, 0.5, 0.05); // single-layer sampler → per-voice velocity LPF
    const velLp = v.nodes.find((n) => n instanceof BiquadFilterNode);
    const strip = e.slots[0].strip;
    const rows = [
      check('reverb send HPF', [F.reverb.hpf]),
      check('reverb send LPF', [F.reverb.lpf]),
      check('delay tone LPF', [F.delay.lines[0].lp]),
      check('lofi tilt LPF', [F.lofi.lpf]),
      check('lofi tilt HPF', [F.lofi.hpf]),
      check('sampler tone LPF (tone .5)', [tone]),
      check('sampler velocity LPF', [velLp]),
      check('strip side HPF (width > 1)', [strip.wHp], 150),
      check('fallback synth LPF', [e.slots[2].inst.lpf]),
      check('drone HPF', [e.drone.hpf]),
    ];
    // 2-pole slope: one octave below 150 Hz ≈ −12.3 dB; tone 1 = Nyquist corner = exact bypass (0 dB at 10 kHz)
    const side75 = +resp([strip.wHp], 75)[0].toFixed(2);
    e.setParam('slots.0.params.tone', 1);
    const toneOpenHz = e.slots[0].inst._toneHz();
    tone.frequency.value = toneOpenHz;
    const toneOpen10k = +resp([tone], 10000)[0].toFixed(4);
    await ctx.startRendering();
    const pass = rows.every((r) => r.ok) && side75 < -11.5 && side75 > -13 && toneOpenHz === SR / 2 && Math.abs(toneOpen10k) < 0.01;
    return { pass, rows: rows.map((r) => `${r.label}: ${r.atFcDb} dB @ ${r.fc} Hz, peak ${r.peakDb}${r.ok ? '' : ' ✗'}`), side75Db: side75, toneOpenHz, toneOpen10kDb: toneOpen10k };
  },

  /** engine-3 #2: slot width (M/S, lows never widened) + slot EQ; width 1 / EQ 0 is bit-exact; mono sources keep their pan law. */
  async slotWidthEq() {
    const { Channel } = await import('/js/engine/fx.js');
    // (1) synthetic L-only tones through a bare strip: 1 kHz (side widened) and 60 Hz (side never widened)
    const strip = async (w, eq) => {
      const ctx = mkCtx(1);
      const sink = new GainNode(ctx);
      sink.connect(ctx.destination);
      const dummy = { input: new GainNode(ctx) };
      const ch = new Channel(ctx, { sum: sink, reverb: dummy, delay: dummy, chorus: dummy }, 0);
      ch.fader.gain.value = 1;
      ch.setWidth(w, 0, true);
      if (eq) ch.setEq(eq[0], eq[1], 0, true);
      const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
      for (const f of [1000, 60]) {
        const o = new OscillatorNode(ctx, { frequency: f });
        o.connect(new GainNode(ctx, { gain: 0.25 })).connect(merge, 0, 0); // left only
        o.start(0);
      }
      merge.connect(ch.input);
      const b = await ctx.startRendering();
      const L = b.getChannelData(0);
      const R = b.getChannelData(1);
      const m = (d, f) => bandMag(d, SR, 0.4, 0.9, f) / bandMag(L, SR, 0.4, 0.9, 1000) * (w === 1 && !eq ? 1 : 1);
      return { L, R, hiL: m(L, 1000), hiR: m(R, 1000), loL: m(L, 60), loR: m(R, 60) };
    };
    const ref = await strip(1);
    const rel = (x, f) => bandMag(x, SR, 0.4, 0.9, f) / bandMag(ref.L, SR, 0.4, 0.9, f);
    const shape = {};
    for (const w of [0, 0.5, 1.5]) {
      const r = await strip(w);
      shape[w] = { hiL: +rel(r.L, 1000).toFixed(3), hiR: +rel(r.R, 1000).toFixed(3), loL: +rel(r.L, 60).toFixed(3), loR: +rel(r.R, 60).toFixed(3) };
    }
    // expected (L-only input a): L' = a(1+w)/2, R' = a(1−w)/2 (w ≤ 1); w 1.5: 1 kHz → 1.25 / 0.25 (R inverted), 60 Hz not
    // widened (the 2-pole side HPF leaves ≈ 0.97 / 0.03)
    const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;
    const shapeOk =
      near(shape[0].hiL, 0.5) && near(shape[0].hiR, 0.5) && near(shape[0].loL, 0.5) && near(shape[0].loR, 0.5) &&
      near(shape[0.5].hiL, 0.75) && near(shape[0.5].hiR, 0.25) && near(shape[0.5].loL, 0.75) && near(shape[0.5].loR, 0.25) &&
      near(shape[1.5].hiL, 1.25) && near(shape[1.5].hiR, 0.25) && near(shape[1.5].loL, 1, 0.05) && shape[1.5].loR < 0.05;
    const eqr = await strip(1, [6, -6]);
    const eqOk = { lo60Db: +db(rel(eqr.L, 60)).toFixed(2), hi1kDb: +db(rel(eqr.L, 1000)).toFixed(2) };
    // shelf responses: low shelf 120 Hz (+6 → +3 at 120, ≈ +5.2 at 60), high shelf 6 kHz (−6 → −3 at 6 kHz, ≈ −6 at 16 kHz)
    const c2 = mkCtx(0.1);
    const ch2 = new Channel(c2, { sum: new GainNode(c2), reverb: { input: new GainNode(c2) }, delay: { input: new GainNode(c2) }, chorus: { input: new GainNode(c2) } }, 0);
    ch2.setEq(6, -6, 0, true);
    const fr = new Float32Array([30, 120, 6000, 16000]);
    const mL = new Float32Array(4), mH = new Float32Array(4), ph = new Float32Array(4);
    ch2.eqLow.gain.value = 6;
    ch2.eqHigh.gain.value = -6;
    ch2.eqLow.getFrequencyResponse(fr, mL, ph);
    ch2.eqHigh.getFrequencyResponse(fr, mH, ph);
    const shelf = [...fr].map((f, i) => +(db(mL[i]) + db(mH[i])).toFixed(2));
    const shelfOk = near(shelf[0], 6, 0.35) && near(shelf[1], 3, 0.2) && near(shelf[2], -3, 0.2) && near(shelf[3], -6, 0.35) && near(eqOk.lo60Db, 5.6, 0.3) && near(eqOk.hi1kDb, 0, 0.3);

    // (2) width 1 + EQ 0 ≡ the old strip (wheel → pan) on a stereo sampler + a mono fallback synth
    const sal = (await import('/js/engine/sampler.js')).normalizeManifest(await (await fetch('/samples/manifest.json')).json(), '/samples/manifest.json');
    const salDef = sal.find((d) => d.id === 'salamander-piano');
    const onlyC5 = (def, wd, fix) => ({ ...def, id: `c5-${wd}-${fix}`, widthDefault: wd, decodeOpts: fix ? def.decodeOpts : undefined, layers: def.layers.filter((L) => L.lo >= 53 && L.hi <= 96).map((L) => ({ ...L, lo: 0, hi: 127, samples: L.samples.filter((s) => s.midi === 72) })) });
    const render = async ({ bypass = false, width = 1, wd = 1, bell = false, fix = false } = {}) => {
      const ctx = mkCtx(2.2);
      const e = await mkEngine(ctx);
      e.registry.samplers.set(`c5-${wd}-${fix}`, onlyC5(salDef, wd, fix));
      await use(e, patch({ 0: slot('sampler', `c5-${wd}-${fix}`, { width }), ...(bell ? { 1: slot('synth', 'bell') } : {}) }, { master: { volume: 1 } }));
      if (bypass) for (const sc of e.slots) if (sc) { sc.strip.wheel.disconnect(); sc.strip.wheel.connect(sc.strip.pan); }
      e.noteOn(72, 80, { when: 0.05 });
      const b = await ctx.startRendering();
      const L = b.getChannelData(0), R = b.getChannelData(1);
      const stDb = +db(Math.sqrt(0.5 * (rms(L, SR, 0.1, 2) ** 2 + rms(R, SR, 0.1, 2) ** 2))).toFixed(2);
      const fixInfo = e.slots[0].inst.layers[0]?.samples[0]?.buffer._monoFix;
      return { L, R, stDb, fixInfo, eff: e.slots[0].strip.width, wdInst: e.slots[0].inst.widthDefault };
    };
    const monoLoss = (r, a = 0.1, b = 2) => {
      const m = new Float32Array(r.L.length);
      for (let i = 0; i < m.length; i++) m[i] = 0.5 * (r.L[i] + r.R[i]);
      const st = Math.sqrt(0.5 * (rms(r.L, SR, a, b) ** 2 + rms(r.R, SR, a, b) ** 2));
      return +(db(st) - db(rms(m, SR, a, b))).toFixed(2);
    };
    const A = await render({ bell: true });
    const B = await render({ bell: true, bypass: true });
    let exact = 0;
    for (let i = 0; i < A.L.length; i++) exact = Math.max(exact, Math.abs(A.L[i] - B.L[i]), Math.abs(A.R[i] - B.R[i]));
    // mono bell at width .5 → identical (S = 0 and the channel count stays 1, so the panner keeps its mono law)
    const soloBell = async (w) => {
      const ctx = mkCtx(1);
      const e = await mkEngine(ctx);
      await use(e, patch({ 1: slot('synth', 'bell', { width: w }) }, { master: { volume: 1 } }));
      e.noteOn(72, 80, { when: 0.05 });
      const b = await ctx.startRendering();
      return { L: b.getChannelData(0), R: b.getChannelData(1) };
    };
    const b1 = await soloBell(1);
    const b5 = await soloBell(0.5);
    let monoSame = 0;
    for (let i = 0; i < b1.L.length; i++) monoSame = Math.max(monoSame, Math.abs(b1.L[i] - b5.L[i]), Math.abs(b1.R[i] - b5.R[i]));
    // (3) the real Salamander C5 (anti-correlated L/R, v9): mono-sum loss vs effective width. Raw file: side gain alone
    // cannot get it under 3 dB above w ≈ 0.43 (loss = 10·log10(1 + w²·S²/M²), S²/M² ≈ 5). With the manifest's
    // maxMonoLossDb 3 (decode-time side limit, stereo RMS kept) it is 3.0 dB at width 1 and < 3 at any width < 1.
    const raw = {};
    for (const w of [1, 0.7, 0.4, 0]) raw[w] = monoLoss(await render({ width: w }));
    const rawLevel = (await render()).stDb;
    const f1 = await render({ fix: true });
    const fixed = { 1: monoLoss(f1), 0.7: monoLoss(await render({ width: 0.7, fix: true })) };
    const shipped = await render({ wd: salDef.widthDefault, fix: true }); // slot width 1 × manifest widthDefault
    fixed.shipped = monoLoss(shipped);
    const levelKept = Math.abs(f1.stDb - rawLevel) < 0.15;
    const pass =
      shapeOk && shelfOk && exact <= 2e-6 && monoSame <= 2e-6 && raw[1] > 6 && raw[0] < 0.01 && raw[0.4] < 3 && raw[0.7] < raw[1] - 2 &&
      fixed[1] <= 3.05 && fixed[0.7] < 3 && fixed.shipped < 3 && levelKept && salDef.decodeOpts?.maxMonoLossDb === 3 &&
      salDef.widthDefault === 0.8 && shipped.wdInst === 0.8 && Math.abs(shipped.eff - 0.8) < 1e-9;
    return {
      pass, shape, shelfDb_30_120_6k_16k: shelf, eqRender: eqOk, bypassMaxDiff: exact, monoSourceWidthDiff: monoSame,
      c5MonoLossRawDb: raw, c5MonoLossFixedDb: fixed, c5StereoDb: { raw: rawLevel, fixed: f1.stDb }, monoFix: f1.fixInfo, widthDefault: salDef.widthDefault, shippedEffWidth: shipped.eff,
    };
  },

  /** engine-3 #3: master EQ + glue compressor (amount 0 ≡ never built; unity on the −23 dBFS reference; less crest). */
  async masterEqGlue() {
    const sal = (await import('/js/engine/sampler.js')).normalizeManifest(await (await fetch('/samples/manifest.json')).json(), '/samples/manifest.json');
    const salDef = sal.find((d) => d.id === 'salamander-piano');
    const chordNotes = [60, 63, 66, 69, 72];
    const loud = { ...salDef, id: 'sal-loud', layers: salDef.layers.filter((L) => L.lo >= 97).map((L) => ({ ...L, lo: 0, hi: 127, samples: L.samples.filter((s) => chordNotes.includes(s.midi)) })) };
    const piano = async (opts, events = []) => {
      const ctx = mkCtx(2.5);
      const e = await mkEngine(ctx, opts);
      e.registry.samplers.set('sal-loud', loud);
      await use(e, patch({ 0: slot('sampler', 'sal-loud', { sends: { reverb: 0.3, delay: 0, chorus: 0 } }), 1: slot('synth', 'warm-pad', { gain: 0.5 }) }, { master: { volume: 1 } }));
      for (const [t, v] of events) e.at(t, (tt) => e.setParam('fx.comp.amount', v, { when: tt }));
      for (const n of [48, 60, 64, 67, 72]) e.noteOn(n, 110, { when: 0.1 });
      const b = await ctx.startRendering();
      return { e, L: b.getChannelData(0), R: b.getChannelData(1) };
    };
    const maxDiff = (a, b, from = 0) => {
      let m = 0;
      for (let i = Math.floor(from * SR); i < a.L.length; i++) m = Math.max(m, Math.abs(a.L[i] - b.L[i]), Math.abs(a.R[i] - b.R[i]));
      return m;
    };
    const never = await piano({ glue: false });
    const zero = await piano({});
    const neverDiff = maxDiff(never, zero);
    const zeroDetached = !zero.e.fx._glueConnected && zero.e.fx.glue.numberOfInputs === 1;
    // engage at .6 s, bypass at 1.2 s → after the 30 ms crossfade + detach it is the dry path again
    const onoff = await piano({}, [[0.6, 1], [1.2, 0]]);
    const afterDiff = maxDiff(never, onoff, 1.3);
    const detachedAfter = onoff.e.fx._glueConnected === false && onoff.e.fx.glueEngaged === false;
    // dynamics of piano chords played loud / soft / loud / soft (C3 C4 E4 G4 C5, vel 110/45/100/40), amount 0 vs 1.
    // NOTE: sample-peak crest factor goes UP (the 10 ms attack lets each hammer transient through while the body is
    // compressed); what the glue reduces is the loudness range (spread of 50 ms RMS) and the loud/soft chord gap.
    const dyn = async (amount) => {
      const need = [48, 60, 63, 66, 72];
      const def = { ...salDef, id: 'sal-dyn', layers: salDef.layers.map((L) => ({ ...L, samples: L.samples.filter((s) => need.includes(s.midi)) })) };
      // the chords start 0.4 s after the commit: the glue's dry→wet crossfade lands GLUE_ENGAGE_DELAY (0.3 s) after it
      // engages (round2-engine M3), so a chord right at the commit would be judged half uncompressed
      const o = 0.4;
      const ctx = mkCtx(4.2 + o);
      const e = await mkEngine(ctx);
      e.registry.samplers.set('sal-dyn', def);
      await use(e, patch({ 0: slot('sampler', 'sal-dyn') }, { master: { volume: 1 }, comp: { amount } }));
      const pat = [[0.1 + o, 110], [1.1 + o, 45], [2.1 + o, 100], [3.1 + o, 40]];
      for (const [t, v] of pat) for (const n of [48, 60, 64, 67, 72]) { e.noteOn(n, v, { when: t }); e.noteOff(n, { when: t + 0.9 }); }
      const b = await ctx.startRendering();
      const L = b.getChannelData(0), R = b.getChannelData(1);
      const rr = (a, c) => Math.sqrt(0.5 * (rms(L, SR, a, c) ** 2 + rms(R, SR, a, c) ** 2));
      const w = [];
      for (let t = 0.12 + o; t < 4 + o; t += 0.05) w.push(db(rr(t, t + 0.05)));
      w.sort((x, y) => x - y);
      const pk = Math.max(peakAbs(L, SR, 0.1 + o, 4 + o), peakAbs(R, SR, 0.1 + o, 4 + o));
      const ch = pat.map(([t]) => db(rr(t + 0.02, t + 0.8)));
      return {
        loudnessRangeDb: +(w[Math.floor(w.length * 0.95)] - w[Math.floor(w.length * 0.1)]).toFixed(1),
        loudSoftGapDb: +((ch[0] + ch[2]) / 2 - (ch[1] + ch[3]) / 2).toFixed(1),
        crestDb: +(db(pk) - db(rr(0.1 + o, 4 + o))).toFixed(2),
        rmsDb: +db(rr(0.1 + o, 4 + o)).toFixed(1),
      };
    };
    const c0 = await dyn(0);
    const c1 = await dyn(1);
    // engage/bypass mid-chord: no clicks (first-difference detector) around the switch
    // (the engage crossfade starts GLUE_ENGAGE_DELAY = 0.3 s after the request: round2-engine M3)
    const clk = [...clicks(onoff.L, SR, 0.55, 1.0), ...clicks(onoff.L, SR, 1.15, 1.35)];
    // reference tone (1 kHz, amplitude .1 = −23.01 dBFS RMS) into the sum at master 1: unity at any amount
    const unity = async (amount) => {
      const ctx = mkCtx(1.2);
      const e = await mkEngine(ctx, { lofi: false });
      await use(e, patch({}, { master: { volume: 1 }, comp: { amount } }), 0);
      const o = new OscillatorNode(ctx, { frequency: 1000 });
      o.connect(new GainNode(ctx, { gain: 0.1, channelCount: 1, channelCountMode: 'explicit' })).connect(e.fx.sum);
      o.start(0);
      const b = await ctx.startRendering();
      return +db(rms(b.getChannelData(0), SR, 0.8, 1.2)).toFixed(3);
    };
    const inDb = +db(0.1 / Math.SQRT2).toFixed(3);
    const ref = {};
    for (const a of [1, 0.5, 0.35]) ref[a] = await unity(a);
    const tbl = (await (await import('/js/engine/fx.js')).measureGlueRef()).map((x) => +x.toFixed(2));
    // master EQ responses: low shelf 100 Hz, peaking 1 kHz Q .8, high shelf 8 kHz
    const c = mkCtx(0.1);
    const e = await mkEngine(c);
    e.setParam('fx.eq.low', 6);
    e.setParam('fx.eq.mid', -4);
    e.setParam('fx.eq.high', 3);
    await c.startRendering();
    const fr = new Float32Array([30, 1000, 16000]);
    const tot = [0, 0, 0];
    for (const n of [e.fx.eqLow, e.fx.eqMid, e.fx.eqHigh]) {
      const m = new Float32Array(3);
      n.getFrequencyResponse(fr, m, new Float32Array(3));
      for (let i = 0; i < 3; i++) tot[i] += db(m[i]);
    }
    const eq = tot.map((x) => +x.toFixed(2));
    const eqOk = Math.abs(eq[0] - 6) < 0.4 && Math.abs(eq[1] + 4) < 0.25 && Math.abs(eq[2] - 3) < 0.3 && e.getParam('fx.eq.mid') === -4;
    const unityOk = Object.values(ref).every((x) => Math.abs(x - inDb) < 0.1);
    const pass = neverDiff <= 1e-5 && zeroDetached && afterDiff <= 1e-5 && detachedAfter && c1.loudnessRangeDb < c0.loudnessRangeDb - 5 && c1.loudSoftGapDb < c0.loudSoftGapDb - 3 && clk.length === 0 && unityOk && eqOk;
    return { pass, neverDiff, zeroDetached, afterBypassDiff: afterDiff, detachedAfter, dynamics0: c0, dynamics1: c1, clicks: clk.length, inDb, unityOutDb: ref, glueRefTableDb: tbl, masterEqDb_30_1k_16k: eq };
  },

  /** engine-3 #4: every FX preset path is a valid §4 address; applying them via setParam gives the intended space/echo. */
  async fxPresets() {
    const P = await import('/js/shared/fx-presets.js');
    const { describe, clamp } = await import('/js/shared/params.js');
    const bad = [];
    for (const list of [P.SPACE_PRESETS, P.ECHO_PRESETS, P.VIBE_PRESETS]) {
      for (const p of list) {
        for (const [path, v] of Object.entries(p.params)) {
          if (!describe(path)) bad.push(`${p.id}: ${path} unknown`);
          else if (clamp(path, v) !== v) bad.push(`${p.id}: ${path}=${v} out of range (→ ${clamp(path, v)})`);
        }
      }
    }
    // every preset applies through engine.setParam and reads back
    {
      const c0 = mkCtx(0.2);
      const e0 = await mkEngine(c0);
      for (const list of [P.SPACE_PRESETS, P.ECHO_PRESETS, P.VIBE_PRESETS]) {
        for (const p of list) {
          P.applyPreset(p, (k, v) => { if (!describe(k).native && !e0.setParam(k, v)) bad.push(`${p.id}: setParam(${k}) refused`); });
          // a native row (the Room's cuts, shimmer) never reaches this engine: taken as set
          const back = P.matchPreset([p], (k) => (describe(k).native ? p.params[k] : e0.getParam(k)), 1e-9);
          if (back !== p) bad.push(`${p.id}: values did not read back`);
        }
      }
      await c0.startRendering();
    }
    // RT60 from the Schroeder integral of an impulse through the reverb (T20: −5 … −25 dB, ×3)
    const rt60 = async (id) => {
      const ctx = mkCtx(12);
      const e = await mkEngine(ctx, { lofi: false });
      await use(e, patch({}, { master: { volume: 1 } }), 0);
      P.applyPreset(P.SPACE_PRESETS.find((p) => p.id === id), (k, v) => {
        if (!describe(k).native) e.setParam(k, v, { when: 0 });
      });
      const b = new AudioBuffer({ length: 64, numberOfChannels: 1, sampleRate: SR });
      b.getChannelData(0)[0] = 0.5;
      const s = new AudioBufferSourceNode(ctx, { buffer: b });
      s.connect(e.fx.reverb.input);
      s.start(1.5); // after the 0.8 s IR crossfade
      const d = (await ctx.startRendering()).getChannelData(0).subarray(Math.floor(1.5 * SR));
      const E = new Float64Array(d.length);
      let acc = 0;
      for (let i = d.length - 1; i >= 0; i--) E[i] = acc += d[i] * d[i];
      const lvl = (i) => 10 * Math.log10(E[i] / E[0]);
      let i5 = 0, i25 = 0;
      while (i5 < d.length && lvl(i5) > -5) i5++;
      i25 = i5;
      while (i25 < d.length && lvl(i25) > -25) i25++;
      return +((3 * (i25 - i5)) / SR).toFixed(2);
    };
    const rt = { room: await rt60('room'), stage: await rt60('stage'), cathedral: await rt60('cathedral') };
    // dotted eighth at 120 bpm = 0.375 s: impulse through the delay, echo lags
    const ctx = mkCtx(2.6);
    const e = await mkEngine(ctx, { lofi: false });
    await use(e, patch({}, { master: { volume: 1 } }), 0);
    e.setTempo(120);
    P.applyPreset(P.ECHO_PRESETS.find((p) => p.id === 'dotted'), (k, v) => e.setParam(k, v, { when: 0 }));
    const b = new AudioBuffer({ length: 64, numberOfChannels: 1, sampleRate: SR });
    b.getChannelData(0)[0] = 0.5;
    const s = new AudioBufferSourceNode(ctx, { buffer: b });
    s.connect(e.fx.delay.input);
    s.start(0.5);
    const lat = chainLatencyProbe(e, 2.2); // between echo 4 (2.0 s) and echo 5 (2.375 s)
    const out = await ctx.startRendering();
    const L = out.getChannelData(0), R = out.getChannelData(1);
    const latency = lat(L);
    // ping-pong: echo k at k × 0.375 s, odd k on the left, even k on the right, within 0.1 + 0.1·k ms (the tone LPF's
    // group delay is ≈ 0.07 ms per pass). The old dL/dR loop added one render quantum (2.9 ms) on some passes.
    const echoes = [1, 2, 3, 4].map((k) => {
      const d = k % 2 ? L : R;
      const c = 0.5 + k * 0.375 + latency;
      let m = 0, at = 0;
      for (let i = Math.floor((c - 0.03) * SR); i < Math.floor((c + 0.03) * SR); i++) if (Math.abs(d[i]) > m) { m = Math.abs(d[i]); at = i; }
      return +((at / SR - 0.5 - latency) * 1000).toFixed(2);
    });
    const echoOk = echoes.every((t, k) => Math.abs(t - 375 * (k + 1)) < 0.1 + 0.1 * (k + 1)) && e.getParam('fx.delay.sync') === '1/8d' && e.fx.delay.p.pingpong === true;
    const pass = bad.length === 0 && rt.cathedral > rt.stage && rt.stage > rt.room && rt.room > 0.5 && echoOk;
    return { pass, invalid: bad, rt60s: rt, dotted120: { echoMs: echoes, expectedMs: [375, 750, 1125, 1500], chainLatencyMs: +(latency * 1000).toFixed(2) } };
  },

  /** engine-3 #5 + #8: secondary "My Samples" manifests (namespaced ids, own group, relative dirs, release default 0.15). */
  async userManifests() {
    const ctx = mkCtx(1.5);
    const e = await mkEngine(ctx, { manifestUrls: [MANIFEST, '/api/user-samples/manifest.json', '/__nohealth/api/user-samples/manifest.json'] });
    const list = e.listInstruments().filter((x) => x.ref.type === 'sampler');
    const mine = list.filter((x) => x.ref.id.startsWith('user:'));
    const keys = e.registry.samplers.get('user:test-keys');
    const harp = e.registry.samplers.get('user:harp');
    const factoryKeys = e.registry.samplers.get('test-keys');
    await use(e, patch({ 0: slot('sampler', 'user:test-keys'), 1: slot('sampler', 'user:harp') }));
    e.noteOn(60, 90, { when: 0.1 });
    e.noteOn(69, 90, { when: 0.1 });
    const d = mono(await ctx.startRendering());
    const plays = db(rms(d, SR, 0.2, 1)) > -40;
    const reloaded = (await e.reloadManifests()).filter((x) => x.ref.id.startsWith('user:')).length;
    const requested = performance.getEntriesByType('resource').map((r) => r.name);
    const noHealthFetched = requested.some((u) => u.includes('/__nohealth/api/user-samples/manifest.json'));
    // default URLs (resolved against the app root) and the lone-manifestUrl back-compat
    const def = new AudioEngine({ context: mkCtx(0.1), instrumentModules: false });
    const lone = new AudioEngine({ context: mkCtx(0.1), manifestUrl: MANIFEST, instrumentModules: false });
    const r = {
      ids: mine.map((x) => `${x.ref.id} [${x.group}]`),
      userKeysRelease: keys?.release,
      harpRelease: harp?.release,
      harpWidthDefault: list.find((x) => x.ref.id === 'user:harp')?.widthDefault,
      harpStripWidth: e.slots[1]?.strip.width,
      userKeysUrl: keys?.layers[0].samples[0].url.replace(location.origin, ''),
      factoryKeysIntact: !!factoryKeys && factoryKeys.group === 'Piano',
      harpTrim: +e.slots[1]?.inst.output.gain.value.toFixed(4),
      plays,
      reloaded,
      noHealthFetched,
      defaults: def.manifestUrls.map((u) => u.replace(location.origin, '')),
      lone: lone.manifestUrls.map((u) => u.replace(location.origin, '')),
    };
    const pass =
      r.ids.length === 2 && r.ids.includes('user:test-keys [My Samples]') && r.ids.includes('user:harp [Plucked (mine)]') && r.userKeysRelease === 0.15 && r.harpRelease === 0.4 &&
      r.harpWidthDefault === 0.5 && Math.abs(r.harpStripWidth - 0.5) < 1e-9 && r.userKeysUrl === '/api/user-samples/keys/C4.wav' && r.factoryKeysIntact && Math.abs(r.harpTrim - Math.pow(10, 3 / 20)) < 1e-3 &&
      plays && reloaded === 2 && !noHealthFetched && r.defaults.join() === '/samples/manifest.json,/api/user-samples/manifest.json' && r.lone.join() === MANIFEST;
    return { pass, ...r };
  },

  /** engine-3 #6 (+ #7 registry side): macro.intensity morphs every pad-like patch, incl. synth-extra pads and organ soft-pad. */
  async padLikeIntensity() {
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx, { instrumentModules: true });
    const has = (t, id) => e.registry.has({ type: t, id });
    const route = { modWheel: { target: 'macro.intensity', min: 0, max: 1 } };
    const ids = [['synth', 'supersaw-pad'], ['synth', 'juno-pad'], ['synth', 'shimmer-pad'], ['organ', 'soft-pad'], ['synth', 'bell']].filter(([t, id]) => has(t, id));
    const morphs = {};
    for (let k = 0; k < ids.length; k += 4) {
      const chunk = ids.slice(k, k + 4);
      const slots = {};
      chunk.forEach(([t, id], i) => (slots[i] = slot(t, id)));
      await use(e, patch(slots, {}, route));
      e.setWheel('mod', 0.6);
      chunk.forEach(([t, id], i) => (morphs[`${t}:${id}`] = +e.slots[i].morph.toFixed(3)));
    }
    const calib = e.listInstruments().find((x) => x.ref.id === 'pluck')?.calibWindow;
    await ctx.startRendering();
    const pads = Object.entries(morphs).filter(([k]) => k !== 'synth:bell');
    const pass = ids.length === 5 && pads.every(([, m]) => m === 0.6) && morphs['synth:bell'] === 0 && Array.isArray(calib) && calib[1] === 1;
    return { pass, morphs, pluckCalibWindow: calib };
  },

  /**
   * round2-engine M1: "no dampers above note 90" is opt-in per manifest entry (`undampedFrom`), on by default only for
   * factory `category: 'piano'`. A sustaining user pack (or any non-piano entry) releases every key.
   */
  async undampedOptIn() {
    const { normalizeManifest } = await import('/js/engine/sampler.js');
    const url = '/__fixtures/test-keys/soft/C4.wav'; // 2.4 s sine, −6 dB/s; claimed as G6 (91) → plays at rate 1
    const entry = (id, extra = {}) => ({ id, name: id, ext: 'wav', release: 0.12, layers: [{ vel: [0, 127], files: { G6: url } }], ...extra });
    const [fPiano, fStrings, fPianoOff] = normalizeManifest({ instruments: [entry('f-piano', { category: 'piano' }), entry('f-strings', { category: 'strings' }), entry('f-piano-off', { category: 'piano', undampedFrom: null })] }, MANIFEST);
    const [uPiano, uStrings, uOptIn] = normalizeManifest({ instruments: [entry('piano', { category: 'piano' }), entry('strings', { category: 'strings' }), entry('optin', { category: 'strings', undampedFrom: 90 })] }, '/api/user-samples/manifest.json', { idPrefix: 'user:', group: 'My Samples' });
    const fields = Object.fromEntries([fPiano, fStrings, fPianoOff, uPiano, uStrings, uOptIn].map((d) => [d.id, d.undampedFrom]));
    const decay = async (def) => {
      const ctx = mkCtx(2.2);
      const e = await mkEngine(ctx);
      e.registry.samplers.set(def.id, def);
      await use(e, patch({ 0: slot('sampler', def.id) }));
      e.noteOn(91, 100, { when: 0.1 });
      e.noteOff(91, { when: 1.0 });
      const d = mono(await ctx.startRendering());
      return +(db(rms(d, SR, 1.6, 1.9)) - db(rms(d, SR, 0.8, 0.95))).toFixed(1); // level after note-off re held
    };
    const rel = { 'f-piano': await decay(fPiano), 'f-strings': await decay(fStrings), 'user:piano': await decay(uPiano), 'user:strings': await decay(uStrings), 'user:optin': await decay(uOptIn) };
    const pass =
      fields['f-piano'] === 90 && fields['f-strings'] === null && fields['f-piano-off'] === null && fields['user:piano'] === null && fields['user:strings'] === null && fields['user:optin'] === 90 &&
      rel['f-piano'] > -10 && rel['user:optin'] > -10 && rel['f-strings'] < -30 && rel['user:piano'] < -30 && rel['user:strings'] < -30;
    return { pass, undampedFrom: fields, afterNoteOffReHeldDb: rel };
  },

  /**
   * round2-engine M2: with a wheel on macro.wash, a song switch lands on the *washed* reverb IR (staged in prepare),
   * and stays there when the wheel then moves inside the same bucket. It used to land on the song's plain size.
   */
  async washAcrossCommit() {
    const ctx = mkCtx(4);
    const e = await mkEngine(ctx, { lofi: false });
    const route = { modWheel: { target: 'macro.wash', min: 0, max: 1 } };
    await use(e, patch({}, { reverb: { size: 0.3, damp: 0.5 } }, route), 0);
    e.setWheel('mod', 1, { when: 0 });
    const R = e.fx.reverb;
    const want = R.irKey(0.9, 0.5);
    const seen = {};
    e.at(1.2, () => (seen.songA = R.active?.key));
    const tok = await e.prepare(patch({}, { reverb: { size: 0.5, damp: 0.5 } }, route));
    const staged = e._plan?.reverb?.key;
    e.at(1.5, (t) => {
      seen.committed = e.commit(tok, { when: t });
      seen.targetAfterCommit = R.targetKey;
    });
    e.at(2.6, (t) => {
      seen.songB = R.active?.key;
      e.setWheel('mod', 0.99, { when: t });
    });
    e.at(3.9, () => (seen.afterWheel = R.active?.key));
    await ctx.startRendering();
    const pass = seen.songA === want && staged === want && seen.committed && seen.targetAfterCommit === want && seen.songB === want && seen.afterWheel === want;
    return { pass, want, staged, ...seen };
  },

  /**
   * round2-engine M3: engaging the glue does not dip the level. 1 kHz reference tone (−23.01 dBFS) at master 1,
   * amount 1 engaged at 2.5 s; 50 ms windows over 2.5–3.2 s stay within ±0.3 dB of the input. Cases: fresh
   * compressor; after an earlier engage on a hot (0.9) signal and a bypass (stale detector); amount changed while
   * the compressor is still settling (the wet must not come in before the crossfade).
   */
  async glueEngageNoDip() {
    const inDb = db(0.1 / Math.SQRT2);
    const run = async (kind) => {
      const ctx = mkCtx(3.3);
      const e = await mkEngine(ctx, { lofi: false });
      await use(e, patch({}, { master: { volume: 1 } }), 0);
      const o = new OscillatorNode(ctx, { frequency: 1000 });
      const g = new GainNode(ctx, { gain: kind === 'stale' ? 0.9 : 0.1, channelCount: 1, channelCountMode: 'explicit' });
      if (kind === 'stale') g.gain.setValueAtTime(0.1, 1.2);
      o.connect(g).connect(e.fx.sum);
      o.start(0);
      if (kind === 'stale') {
        e.at(0.2, (t) => e.setParam('fx.comp.amount', 0.9, { when: t }));
        e.at(1.0, (t) => e.setParam('fx.comp.amount', 0, { when: t }));
      }
      e.at(2.5, (t) => e.setParam('fx.comp.amount', kind === 'retarget' ? 0.5 : 1, { when: t }));
      if (kind === 'retarget') e.at(2.6, (t) => e.setParam('fx.comp.amount', 1, { when: t }));
      const b = await ctx.startRendering();
      const L = b.getChannelData(0);
      const w = [];
      for (let t = 2.5; t + 0.05 <= 3.2 + 1e-9; t += 0.05) w.push(+(db(rms(L, SR, t, t + 0.05)) - inDb).toFixed(2));
      return { minDb: Math.min(...w), maxDb: Math.max(...w), engaged: e.fx.glueEngaged };
    };
    const r = { fresh: await run('fresh'), stale: await run('stale'), retarget: await run('retarget') };
    const pass = Object.values(r).every((x) => x.engaged && x.minDb > -0.3 && x.maxDb < 0.3);
    return { pass, inDb: +inDb.toFixed(2), windowsReInputDb: r };
  },

  /**
   * round2-engine m1–m3: a failed My Samples reload keeps the user instruments; a successful one clears the sample
   * cache's failure marks and unreferenced buffers for user URLs (factory ones untouched); a hand-edited manifest's
   * `release` and `gainTrim` are clamped (with a warning).
   */
  async userManifestGuards() {
    const { normalizeManifest } = await import('/js/engine/sampler.js');
    const ctx = mkCtx(0.5);
    const e = await mkEngine(ctx, { manifestUrls: [MANIFEST, '/api/user-samples/manifest.json'] });
    const warns = [];
    e.addEventListener('warn', (ev) => warns.push(ev.detail.message));
    const userIds = () => [...e.registry.samplers.keys()].filter((id) => id.startsWith('user:')).sort().join();
    const before = userIds();
    const uC4 = new URL('/api/user-samples/keys/C4.wav', location.href).href;
    const uA4 = new URL('/api/user-samples/keys/A4.wav', location.href).href;
    const fC4 = new URL('/__fixtures/test-keys/soft/C4.wav', location.href).href;
    const C = e.cache;
    C.failed.set(uA4, { at: Date.now(), permanent: true }); // (uC4 is decoded for real below, by user:test-keys)
    C.failed.set(fC4, { at: Date.now(), permanent: true });
    const fake = (refs) => ({ buffer: null, bytes: 100, refs: new Set(refs), lastUsed: 0 });
    C.entries.set(uA4, fake([]));
    C.entries.set(fC4, fake([]));
    C.bytes += 200;
    // synthetic failures (a real 503 would log a console error): manifest 503, then health unreachable
    const realFetch = window.fetch;
    const fail = async (mode) => {
      window.fetch = (u, o) => {
        const s = String(u);
        if (mode === '503' && s.includes('/api/user-samples/manifest.json')) return Promise.resolve(new Response('busy', { status: 503 }));
        if (mode === 'net' && s.includes('/api/health')) return Promise.reject(new TypeError('Failed to fetch'));
        if (mode === 'off' && s.includes('/api/health')) return Promise.resolve(new Response(JSON.stringify({ ok: true, userSamples: false }), { status: 200 }));
        return realFetch(u, o);
      };
      try {
        await e.reloadManifests();
      } finally {
        window.fetch = realFetch;
      }
      return userIds();
    };
    const after503 = await fail('503');
    const afterNet = await fail('net');
    const marksKept = C.failed.has(uA4) && C.entries.has(uA4);
    await use(e, patch({ 0: slot('sampler', 'user:test-keys') }));
    const notFallback = e.slots[0]?.inst && !e.slots[0].inst.isFallback && e.slots[0].inst.id === 'user:test-keys';
    const failWarned = warns.some((m) => /My Samples reload failed/.test(m));
    const afterOff = await fail('off'); // not served any more: the user entries do go
    await e.reloadManifests();
    const afterOk = userIds();
    const cache = {
      userFailedCleared: !C.failed.has(uA4),
      userEntryDropped: !C.entries.has(uA4),
      userReferencedKept: C.entries.has(uC4),
      factoryFailedKept: C.failed.has(fC4),
      factoryEntryKept: C.entries.has(fC4),
    };
    C.entries.set('x:ref', fake(['owner']));
    const refKept = C.invalidate(['x:ref']).dropped === 0 && C.entries.has('x:ref');
    // m3: clamping (secondary manifest, hand-edited values)
    const cw = [];
    const [hot] = normalizeManifest({ instruments: [{ id: 'hot', layers: [{ vel: [0, 127], files: { C4: 'a.wav' } }], release: 3, gainTrim: 40 }] }, '/api/user-samples/manifest.json', { idPrefix: 'user:', warn: (m) => cw.push(m) });
    const clamped = { release: hot.release, releaseParamDefault: hot.params.find((p) => p.key === 'release').default, gainTrimDb: hot.gainTrimDb, warnings: cw.length };
    await ctx.startRendering();
    const pass =
      before === 'user:harp,user:test-keys' && after503 === before && afterNet === before && marksKept && notFallback && failWarned && afterOff === '' && afterOk === before &&
      Object.values(cache).every(Boolean) && refKept && clamped.release === 1.5 && clamped.releaseParamDefault === 1.5 && clamped.gainTrimDb === 30 && clamped.warnings === 2;
    return { pass, before, after503, afterNet, marksKeptOnFailure: marksKept, userInstrumentNotFallback: notFallback, failWarned, afterNotServed: afterOff, afterOk, cache, refKept, clamped };
  },

  /**
   * polish-1: engine.slotLevel(i), the strip meters' tap. Created on the first read (not for an empty slot), reads
   * the slot's own level (a quiet slot 1 next to a loud slot 0), disconnected SLOT_TAP_IDLE_SEC after the last read
   * (not after the first), recreated by the next read, and a song switch taps the new strip. A just-connected
   * analyser has not run yet, so the first read of a fresh tap is zeros (a meter shows it one frame later).
   */
  async slotLevelTap() {
    const ctx = mkCtx(4.2);
    const e = await mkEngine(ctx);
    const A = patch({ 0: slot('synth', 'warm-pad'), 2: slot('synth', 'warm-pad', { gain: 0.1 }) });
    await use(e, A);
    const tokB = await e.prepare(A); // the same song again: a fresh strip (gapless commit at 3.2)
    const out = { bad: e.slotLevel(9), empty: e.slotLevel(1), tapsEmpty: e.slotTapCount() };
    out.first = e.slotLevel(0); // t = 0: tap created, silent
    out.tapsFirst = e.slotTapCount();
    e.noteOn(60, 110, { when: 0.1 });
    e.at(0.5, () => e.slotLevel(2)); // connects slot 2's tap (a fresh analyser reads zeros until it has run)
    e.at(0.8, () => {
      out.loud = e.slotLevel(0);
      out.quiet = e.slotLevel(2);
      out.taps08 = e.slotTapCount();
    });
    e.at(2.3, () => (out.taps23 = e.slotTapCount())); // last read 0.8 → still connected at 2.3 (first read + 2 s passed)
    e.at(3.0, () => (out.taps30 = e.slotTapCount())); // 0.8 + 2 s idle → released
    e.at(3.2, (t) => (out.committed = e.commit(tokB, { when: t })));
    e.noteOn(64, 110, { when: 3.3 });
    e.at(3.5, () => e.slotLevel(0)); // a fresh tap on the new strip
    e.at(3.8, () => {
      out.again = e.slotLevel(0);
      out.tapsAgain = e.slotTapCount();
      out.newStripTapped = !!e._slotTaps[0]?.strips.has(e.slots[0].strip);
    });
    await ctx.startRendering();
    await settle();
    e._teardown();
    out.tapsAfterTeardown = e._slotTaps.filter(Boolean).length;
    const r = (x) => x && { peak: +x.peak.toFixed(4), rms: +x.rms.toFixed(4) };
    const pass = out.bad === null && out.empty?.peak === 0 && out.tapsEmpty === 0 && out.first?.peak === 0 &&
      out.tapsFirst === 1 && out.loud?.peak > 0.01 && out.loud.rms > 0 && out.loud.rms <= out.loud.peak &&
      out.quiet?.peak > 0 && out.quiet.peak < out.loud.peak / 5 && out.taps08 === 2 && out.taps23 === 2 &&
      out.taps30 === 0 && out.committed === true && out.again?.peak > 0.01 && out.tapsAgain === 1 &&
      out.newStripTapped && out.tapsAfterTeardown === 0;
    return { pass, ...out, first: r(out.first), loud: r(out.loud), quiet: r(out.quiet), again: r(out.again) };
  },

  // idle-cpu #1 (reviews/idle-cpu.md): a fresh slot's instrument is connected to its strip on its first note (poly
  // and mono paths), never at prepare/commit, and that first note sounds. A reused instance keeps its connection.
  // idle-cpu #2 (2): a synth drone held at drone.gain 0 for DRONE_PARK_SEC is parked (its voices end: a silent
  // drone still costs its voices), a short dip is not, and raising the gain restarts it in the latest key.
  async droneParkGain0() {
    const { DRONE_PARK_SEC } = await import('/js/engine/drone.js');
    const P = DRONE_PARK_SEC;
    const ctx = mkCtx(P + 8, 22050);
    const e = await mkEngine(ctx);
    const D = e.drone;
    D.configure({ mode: 'synth', gain: 0.8, fade: 0.2 }, { when: 0 });
    D.setKey(0, { when: 0 });
    const out = {};
    const snap = (k) => e.at(k === 'dip' ? 1.2 : k, () => (out[k] = { voices: D.liveVoiceCount(), parked: !!D.parked, layers: D.layers.length }));
    e.at(0.5, (t) => D.setParam('gain', 0, t)); // a dip…
    e.at(1.0, (t) => D.setParam('gain', 0.8, t)); // …back up after 0.5 s: never parks
    e.at(1.5, (t) => D.setParam('gain', 0, t));
    snap('dip');
    snap(1.5 + P - 0.3); // still sounding just before the park
    e.at(1.5 + P + 0.1, (t) => D.setKey(7, { when: t })); // parked: the key is remembered, nothing starts
    snap(1.5 + P + 1.0); // parked, voices ended
    e.at(1.5 + P + 1.5, (t) => D.setParam('gain', 0.8, t)); // resume in G
    snap(1.5 + P + 3.0);
    const d = mono(await ctx.startRendering());
    await settle();
    const sr = 22050;
    const late = rms(d, sr, 1.5 + P + 4.5, 1.5 + P + 6.5);
    const g = bandMag(d, sr, 1.5 + P + 4.5, 1.5 + P + 6.5, 98); // G2: root of the new key's voicing (G2 D3 G3)
    const c = bandMag(d, sr, 1.5 + P + 4.5, 1.5 + P + 6.5, 130.81); // C3: the old key's root, absent from G's
    out.lateDb = +db(late).toFixed(1);
    out.gOverCDb = +db(g / c).toFixed(1);
    out.hasG = g > 4 * c;
    const k1 = 1.5 + P - 0.3;
    const k2 = 1.5 + P + 1.0;
    const k3 = 1.5 + P + 3.0;
    const pass = out.dip.voices > 0 && !out.dip.parked && out[k1].voices > 0 && !out[k1].parked && out[k2].parked &&
      out[k2].voices === 0 && out[k2].layers === 0 && !out[k3].parked && out[k3].voices > 0 && D.key.pc === 7 &&
      out.lateDb > -50 && out.hasG;
    return { pass, park: P, ...out };
  },

  async idleArm() {
    const ctx = mkCtx(1.4);
    const e = await mkEngine(ctx);
    const A = patch({ 0: slot('synth', 'warm-pad', { highNote: 59 }), 1: slot('synth', 'warm-pad', { lowNote: 60, mono: 'lowest' }) });
    await use(e, A);
    const armed = () => e.slots.slice(0, 2).map((s) => !!s?.armed);
    const out = { afterCommit: armed() };
    e.noteOn(48, 110, { when: 0.1 }); // slot 0 only (split), poly path
    out.afterLow = armed();
    e.noteOn(72, 110, { when: 0.6 }); // slot 1 only, mono path
    out.afterHigh = armed();
    const s0 = e.slots[0];
    await use(e, A, 0); // same song again: both instances reused, still connected
    out.reused = e.slots[0] === s0 && armed().every(Boolean);
    const d = mono(await ctx.startRendering());
    out.lowPeak = +peakAbs(d, SR, 0.3, 0.55).toFixed(4);
    out.bothPeak = +peakAbs(d, SR, 0.9, 1.35).toFixed(4);
    const pass = out.afterCommit.join() === 'false,false' && out.afterLow.join() === 'true,false' &&
      out.afterHigh.join() === 'true,true' && out.reused && out.lowPeak > 0.01 && out.bothPeak > out.lowPeak;
    return { pass, ...out };
  },

  /**
   * sustain (CONTRACT_CHANGES "## sustain"): the real Salamander A1 (v9, a 20.0 s file) held with the pedal rings to
   * its natural end with the manifest cap (maxSec 30), where the legacy 16 s cap (fade 15 → 16 s) silenced it. Also:
   * the cache variants (long key only for truncated samples; neighbour preloads at the legacy cap; a current song that
   * starts on a preloaded legacy copy upgrades to the long one in the background).
   */
  async sustainLongCap() {
    const sal = (await import('/js/engine/sampler.js')).normalizeManifest(await (await fetch('/samples/manifest.json')).json(), '/samples/manifest.json');
    const salDef = sal.find((d) => d.id === 'salamander-piano');
    const pick = (id, notes, opts) => ({ ...salDef, id, decodeOpts: opts, layers: salDef.layers.filter((L) => L.lo === 53).map((L) => ({ ...L, lo: 0, hi: 127, samples: L.samples.filter((s) => notes.includes(s.midi)) })) });
    const legacyOpts = { ...salDef.decodeOpts, maxSec: undefined };
    const render = async (opts) => {
      const ctx = mkCtx(19);
      const e = await mkEngine(ctx);
      e.registry.samplers.set('a1', pick('a1', [33], opts));
      await use(e, patch({ 0: slot('sampler', 'a1') }, { master: { volume: 1 } }));
      e.noteOn(33, 127, { when: 0.1 });
      e.sustain(true, { when: 0.5 }); // CC64 at 0.5 s
      e.noteOff(33, { when: 1 }); // the pedal holds it
      const buf = e.slots[0].inst.layers[0].samples[0].buffer;
      const b = await ctx.startRendering();
      // stereo RMS (the file's mid/side is kept; a mono sum would read the anti-phase part as quieter)
      const L = b.getChannelData(0);
      const R = b.getChannelData(1);
      const st = (a, z) => db(Math.sqrt(0.5 * (rms(L, SR, a, z) ** 2 + rms(R, SR, a, z) ** 2)));
      return { st, lenSec: +(buf.length / SR).toFixed(2), capped: buf._capped };
    };
    const now = await render(salDef.decodeOpts);
    const old = await render(legacyOpts);
    const at18 = +now.st(17.9, 18.1).toFixed(1);
    const old17 = old.st(16.5, 17.5);
    const old14 = +old.st(13.9, 14.1).toFixed(1);
    const now14 = +now.st(13.9, 14.1).toFixed(1);
    // cache variants: A1 (20 s, truncated at 16) gets a long key, C7 (≈ 4 s) collapses to its URL once decoded
    const ctx2 = mkCtx(0.5);
    const e2 = await mkEngine(ctx2);
    e2.registry.samplers.set('two', pick('two', [33, 96], salDef.decodeOpts));
    const P = patch({ 0: slot('sampler', 'two') });
    const [a1, c7] = e2.registry.samplers.get('two').layers[0].samples;
    await e2.preload([P], { pin: 'replace' }); // no song playing: a neighbour → legacy keys
    const preKeys = [...e2.cache.pinned].sort();
    const neighbourLegacy = preKeys.join() === [a1.url, c7.url].sort().join();
    await use(e2, P); // now it is the current song: A1 starts on the legacy copy, then upgrades
    const inst = e2.slots[0].inst;
    const startLen = inst.layers[0].samples.find((s) => s.midi === 33).buffer.length / SR;
    await inst.upgraded;
    const upLen = inst.layers[0].samples.find((s) => s.midi === 33).buffer.length / SR;
    const longKey = e2.cache.keyOf(a1.url, 33, 30);
    const shortKey = e2.cache.keyOf(c7.url, 96, 30);
    const curKeys = e2._sampleJobs([P]).urls.sort();
    const legacyRefDropped = !e2.cache.entries.get(a1.url)?.refs.has(inst) && e2.cache.entries.get(longKey)?.refs.has(inst);
    const est = e2.cache.estimateBytes([longKey]);
    const estExact = est.unknown === 0 && est.bytes === e2.cache.entries.get(longKey).bytes;
    await ctx2.startRendering();
    const variants = { neighbourLegacy, startLen: +startLen.toFixed(2), upLen: +upLen.toFixed(2), upgrades: inst.upgrades,
      longKey: longKey !== a1.url, shortCollapses: shortKey === c7.url, curKeys: curKeys.join() === [longKey, c7.url].sort().join(),
      legacyRefDropped, estExact };
    const pass = now.lenSec > 19.5 && now.capped === false && old.lenSec === 16 && old.capped === true && at18 > -50 &&
      old17 < -90 && Math.abs(now14 - old14) < 0.5 && neighbourLegacy && Math.abs(startLen - 16) < 0.01 &&
      upLen > 19.5 && inst.upgrades === 1 && variants.longKey && variants.shortCollapses && variants.curKeys &&
      legacyRefDropped && estExact;
    return { pass, bufferSec: { now: now.lenSec, legacy: old.lenSec }, at18Db: at18, legacyAt17Db: String(old17), at14Db: { now: now14, legacy: old14 }, variants };
  },

  /**
   * sustain critic: (a) a long variant is the legacy buffer plus a tail — processSample's mono-loss factors are
   * measured on what the legacy cap keeps, so every Salamander v9 sample the legacy cap truncated is bit-identical up
   * to the legacy fade (the whole-buffer stats moved existing songs by up to 3.4e-5); (b) an instrument disposed
   * while a long-variant upgrade decode is in flight holds no cache reference afterwards (it leaked one buffer).
   */
  async sustainVariants() {
    const { normalizeManifest, processSample } = await import('/js/engine/sampler.js');
    const defs = normalizeManifest(await (await fetch('/samples/manifest.json')).json(), '/samples/manifest.json');
    const sal = defs.find((d) => d.id === 'salamander-piano');
    const ctx = mkCtx(0.1);
    let truncated = 0;
    let monoFixed = 0;
    let worst = 0;
    for (const s of sal.layers.find((L) => L.lo === 53).samples) {
      const raw = await ctx.decodeAudioData(await (await fetch(s.url)).arrayBuffer());
      const legacy = processSample(raw, s.midi, { ...sal.decodeOpts, maxSec: undefined });
      if (!legacy._capped) continue;
      const long = processSample(raw, s.midi, sal.decodeOpts);
      truncated++;
      if (legacy._monoFix && legacy._monoFix.mid !== 1) monoFixed++;
      const n = legacy.length - Math.round(1.0 * SR); // before the legacy 1 s fade-out
      for (let c = 0; c < legacy.numberOfChannels; c++) {
        const a = legacy.getChannelData(c);
        const b = long.getChannelData(c);
        for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
      }
    }
    // (b) the upgrade/dispose race: legacy copies from a neighbour preload, then the song becomes current
    const ctx2 = mkCtx(0.5);
    const e = await mkEngine(ctx2, { manifestUrl: '/samples/manifest.json' });
    const P = patch({ 0: slot('sampler', 'upright-piano') });
    await e.preload([P], { pin: 'none' });
    await use(e, P); // ready: the first upgrade decode is in flight now
    const inst = e.slots[0].inst;
    inst.dispose();
    await inst.upgraded;
    const leaked = [...e.cache.entries.values()].filter((x) => x.refs.has(inst)).length;
    await ctx2.startRendering();
    const pass = truncated >= 5 && worst === 0 && leaked === 0;
    return { pass, truncatedV9: truncated, withMonoFix: monoFixed, prefixMaxDiff: worst, refsAfterDispose: leaked };
  },

  /**
   * sustain: slots.<i>.release replaces the instrument's release (time to −60 dB after key-up) for voice.js voices
   * (Church Organ, own release 1.5 s) and BasicVoice (fallback warm-pad); null = the instrument's own again.
   */
  async sustainRelease() {
    const decayTo60 = (d, tOff) => {
      const ref = db(rms(d, SR, tOff - 0.1, tOff));
      for (let t = tOff; t + 0.01 <= d.length / SR; t += 0.005) if (db(rms(d, SR, t, t + 0.01)) < ref - 60) return +(t - tOff).toFixed(3);
      return Infinity;
    };
    const run = async (type, id, release, modules, reset = false) => {
      const ctx = mkCtx(5);
      const e = await mkEngine(ctx, { instrumentModules: modules });
      await use(e, patch({ 0: slot(type, id, release === undefined ? {} : { release }) }, { master: { volume: 1 } }));
      if (reset) e.setParam('slots.0.release', null, { when: 0 });
      e.noteOn(60, 100, { when: 0.1 });
      e.noteOff(60, { when: 1 });
      const d = mono(await ctx.startRendering());
      return decayTo60(d, 1);
    };
    const organ = { own: await run('organ', 'church', undefined, true), r03: await run('organ', 'church', 0.3, true),
      r4: await run('organ', 'church', 4, true), reset: await run('organ', 'church', 4, true, true) };
    const pad = { own: await run('synth', 'warm-pad', undefined, false), r03: await run('synth', 'warm-pad', 0.3, false),
      r1: await run('synth', 'warm-pad', 1, false) };
    const near = (a, b, tol) => Math.abs(a - b) <= tol;
    const pass = near(organ.own, 1.5, 0.15) && near(organ.r03, 0.3, 0.06) && near(organ.r4, 4, 0.3) && near(organ.reset, organ.own, 0.02) &&
      near(pad.r03, 0.3, 0.06) && near(pad.r1, 1, 0.1) && pad.own > 2.5;
    return { pass, decayTo60s: { organ, pad } };
  },

  /** sustain: pedalHold 4 s fades a pedalled pad after 4 s under the pedal (over 1 s); 'natural' keeps it ringing. */
  async sustainPedalHold() {
    const run = async (pedalHold, mono1 = false) => {
      const ctx = mkCtx(6);
      const e = await mkEngine(ctx, { instrumentModules: true });
      await use(e, patch({ 1: slot('synth', 'warm-pad', { pedalHold, ...(mono1 ? { mono: 'lowest' } : {}) }) }, { master: { volume: 1 } }));
      e.sustain(true, { when: 0.05 });
      e.noteOn(60, 100, { when: 0.1 });
      e.noteOff(60, { when: 0.5 }); // pedal-held from here: the 4 s count starts at the key lift
      const d = mono(await ctx.startRendering());
      return { at3: db(rms(d, SR, 2.9, 3.1)), at5: db(rms(d, SR, 4.95, 5.05)), at58: db(rms(d, SR, 5.7, 5.9)), pedaled: e.pedaled.size };
    };
    const nat = await run('natural');
    const h4 = await run(4);
    const m4 = await run(4, true);
    const r = (x) => +x.toFixed(1);
    const out = { natural: { at3: r(nat.at3), at5: r(nat.at5) }, hold4: { at3: r(h4.at3), at5: r(h4.at5), at58: r(h4.at58) },
      mono4: { at5: r(m4.at5) } };
    const pass = Math.abs(h4.at3 - nat.at3) < 0.5 && h4.at5 <= nat.at5 - 12 && h4.at58 < nat.at5 - 50 && nat.at5 > -40 &&
      m4.at5 <= nat.at5 - 12 && h4.pedaled === 0;
    return { pass, ...out };
  },

  // v11-touch: noteOn's {touch} (the playing keyboard's curve) reaches the 'normal' slots only; named and custom slot
  // curves override it; the named curves are bit-identical to before; setParam of touch.* / velocityCurve applies on
  // the next note
  async touchCurves() {
    const ctx = mkCtx(2);
    const e = await mkEngine(ctx);
    const { compileTouch, touchAt } = await import('/js/shared/touch-curve.js');
    const custom = { shape: 2, min: 0.1, max: 0.9, top: 100 };
    await use(e, patch({
      0: slot('synth', 'soft-keys'),
      1: slot('synth', 'warm-pad', { velocityCurve: 'soft' }),
      2: slot('synth', 'bell', { velocityCurve: 'custom', touch: custom }),
      3: slot('synth', 'soft-keys', { velocityCurve: 'fixed', highNote: 127, mono: 'off' }),
    }));
    const got = [[], [], [], []];
    e.slots.forEach((sc, i) => {
      const orig = sc.inst.noteOn.bind(sc.inst);
      sc.inst.noteOn = (n, v01, t) => {
        got[i].push(v01);
        return orig(n, v01, t);
      };
    });
    const kbd = compileTouch({ shape: 0.5, min: 0.2, max: 1, top: 90 });
    const old = (v, c) => {
      const x = Math.min(1, Math.max(0, v / 127));
      return c === 'soft' ? Math.pow(x, 0.6) : c === 'hard' ? Math.pow(x, 1.6) : c === 'fixed' ? 100 / 127 : x;
    };
    e.noteOn(60, 64, { when: 0.1 });
    e.noteOff(60, { when: 0.2 });
    e.noteOn(62, 64, { when: 0.3, touch: kbd });
    e.noteOff(62, { when: 0.4 });
    e.noteOn(64, 64, { when: 0.5, touch: { shape: 0.5, min: 0.2, max: 1, top: 90 } }); // a plain spec is compiled
    e.noteOff(64, { when: 0.6 });
    e.setParam('slots.2.touch.shape', 1, { when: 0.7 });
    e.setParam('slots.1.velocityCurve', 'hard', { when: 0.7 });
    e.noteOn(65, 64, { when: 0.8 });
    e.noteOff(65, { when: 0.9 });
    e.setParam('slots.0.velocityCurve', 'custom', { when: 1 }); // no touch rows: the defaults = linear
    e.noteOn(67, 30, { when: 1.1, touch: kbd });
    e.noteOff(67, { when: 1.2 });
    await ctx.startRendering();
    const k64 = touchAt(kbd, 64);
    const checks = {
      plainNormal: got[0][0] === 64 / 127,
      plainSoft: got[1][0] === old(64, 'soft'),
      plainCustom: Math.abs(got[2][0] - touchAt(compileTouch(custom), 64)) < 1e-12,
      plainFixed: got[3][0] === 100 / 127,
      kbdNormal: Math.abs(got[0][1] - k64) < 1e-12 && Math.abs(got[0][2] - k64) < 1e-12,
      kbdIgnoredByOverrides: got[1][1] === old(64, 'soft') && got[3][1] === 100 / 127 && got[2][1] === got[2][0],
      setParamShape: Math.abs(got[2][3] - (0.1 + 0.8 * 0.64)) < 1e-12,
      setParamCurve: got[1][3] === old(64, 'hard'),
      customDefaults: got[0][4] === 30 / 127,
    };
    return { pass: Object.values(checks).every(Boolean), ...checks, got: got.map((a) => a.map((x) => +x.toFixed(4))) };
  },

  // v11-touch: patch.expression.curve 'log' tapers the pedal (half travel = 9/99 of the range; linear unchanged) and
  // swell.pedal swells the drone while the sustain pedal is down, letting go when it lifts or a song without it plays
  async exprCurveAndPedalSwell() {
    const ctx = mkCtx(12);
    const e = await mkEngine(ctx);
    const R = { modWheel: { target: 'none', min: 0, max: 1 }, expression: { target: 'slots.1.gain', min: 0, max: 1 } };
    await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, R));
    e.expression(0.5, { when: 0 });
    const lin = e._factorFor('slots.1.gain');
    e.setRouting({ expression: { ...R.expression, curve: 'log' } }, { when: 0 });
    const log = e._factorFor('slots.1.gain');
    e.setRouting({ expression: { ...R.expression, curve: 'bogus' } }, { when: 0 });
    const bogus = e._factorFor('slots.1.gain');
    e.setRouting({ swell: { seconds: 8, pedal: true } }, { when: 0 });
    e.drone.configure({ mode: 'synth', gain: 0.25, fade: 1 }, { when: 0 });
    e.drone.setKey(0, { when: 0 });
    const g = {};
    // v11-review-fixes R-1: the swell is an absolute target on drone.level (no longer a factor on bendGain)
    const swell = () => (e.drone.level.gain.value * e.drone.bendGain.gain.value) / 0.25;
    e.at(2.4, () => (g.rest = swell()));
    e.sustain(true, { when: 2.5 });
    e.at(5.5, () => (g.swelled = swell()));
    e.sustain(false, { when: 6 });
    e.at(9.5, () => (g.back = swell()));
    e.at(9.6, () => {
      e.sustain(true, { when: 9.6 });
      e.setRouting({ swell: { seconds: 8 } }, { when: 9.7 }); // combo off while held → lets go
    });
    e.at(11.9, () => (g.comboOff = swell()));
    const d = mono(await ctx.startRendering());
    const lvl = { rest: db(rms(d, SR, 1.8, 2.4)), swelled: db(rms(d, SR, 5.2, 5.9)), back: db(rms(d, SR, 9.2, 9.5)) };
    // drone.gain 0.25 → the swell rises toward drone.gain 1: ×4 = +12 dB (± the drone's own movement)
    const pass = Math.abs(lin - 0.5) < 1e-12 && Math.abs(log - 9 / 99) < 1e-9 && Math.abs(bogus - 0.5) < 1e-12 &&
      Math.abs(g.rest - 1) < 1e-6 && g.swelled > 3.5 && g.back < 1.1 && g.comboOff < 2 &&
      lvl.swelled - lvl.rest > 10 && lvl.swelled - lvl.rest < 14.5 && Math.abs(lvl.back - lvl.rest) < 1.5;
    return { pass, lin, log, bogus, ...g, lvl };
  },

  /**
   * v11-scenes: a scene change (setParam {glide}) moves a slot fader and the drone level linearly over the glide,
   * from wherever they are, also when a second press lands mid-glide; a held note keeps sounding. Measured on a
   * sine-like bass: the max sample delta (|x[i] − x[i−1]|) across the switch stays within the steady signal's (a level
   * change only scales the sine), and the second difference has no spike. A hard step at the same moment (positive
   * control) is caught by the same measure.
   */
  async sceneGlide() {
    const GLIDE = 0.5;
    const T = 1.0;
    const maxD1 = (d, a, b) => {
      let m = 0;
      for (let i = Math.max(1, Math.floor(a * SR)); i < Math.min(d.length, Math.floor(b * SR)); i++) m = Math.max(m, Math.abs(d[i] - d[i - 1]));
      return m;
    };
    const maxD2 = (d, a, b) => {
      let m = 0;
      for (let i = Math.max(2, Math.floor(a * SR)); i < Math.min(d.length, Math.floor(b * SR)); i++) m = Math.max(m, Math.abs(d[i] - 2 * d[i - 1] + d[i - 2]));
      return m;
    };
    const run = async (mode) => {
      const ctx = mkCtx(3.2);
      const e = await mkEngine(ctx);
      await use(e, patch({ 0: slot('synth', 'sub-bass', { gain: 1, params: { tri: 0, tone: 1 } }) }), 0);
      e.noteOn(57, 120, { when: 0.1 }); // held to the end: the scene change must not touch it
      const at = {};
      if (mode === 'glide') {
        // footswitch twice: down to 0.25, and 200 ms later (mid-glide) up to 1.0 — the second starts where the first is
        e.at(T, (t) => e.setParam('slots.0.gain', 0.25, { when: t, glide: GLIDE }));
        e.at(T + 0.2, (t) => e.setParam('slots.0.gain', 1, { when: t, glide: GLIDE }));
        e.at(T + 0.1, () => (at.mid = e.slots[0].faderMove));
      } else if (mode === 'step') {
        e.at(T, (t) => setNow(e.slots[0].strip.fader.gain, 0.25, t)); // positive control: a hard step
      }
      const d = (await ctx.startRendering()).getChannelData(0);
      await settle();
      const steady = Math.max(maxD1(d, T - 0.4, T - 0.01), maxD1(d, 2.6, 3.0));
      const steadyD2 = Math.max(maxD2(d, T - 0.4, T - 0.01), maxD2(d, 2.6, 3.0));
      const cl = clicks(d, SR, T - 0.1, T + 0.9);
      return {
        ratio: +(maxD1(d, T - 0.01, T + 0.75) / steady).toFixed(3),
        d2Ratio: +(maxD2(d, T - 0.01, T + 0.75) / steadyD2).toFixed(3),
        clicks: cl.length,
        // level through the glide: 10 ms RMS just before, at the turn (T+0.2: 1 − 0.75·0.4 = 0.7) and at the end
        before: +db(rms(d, SR, T - 0.05, T - 0.04)).toFixed(1),
        dip: +db(rms(d, SR, T + 0.195, T + 0.205)).toFixed(1),
        end: +db(rms(d, SR, 2.9, 3.0)).toFixed(1),
        held: e.sounding.has(57),
        midMove: at.mid ? { from: at.mid.from, to: at.mid.to, dur: at.mid.dur } : null,
      };
    };
    const glide = await run('glide');
    const step = await run('step');
    // drone: the same glide on drone.gain (engine setParam → Drone.setParam)
    const ctx = mkCtx(3);
    const e = await mkEngine(ctx);
    e.drone.configure({ mode: 'synth', gain: 0.8, fade: 0.2 }, { when: 0 });
    e.drone.setKey(9, { when: 0 });
    e.at(1.5, (t) => e.setParam('drone.gain', 0.2, { when: t, glide: GLIDE }));
    const dd = mono(await ctx.startRendering());
    await settle();
    const drone = {
      clicks: clicks(dd, SR, 1.3, 2.3).length,
      before: +db(rms(dd, SR, 1.3, 1.5)).toFixed(1),
      mid: +db(rms(dd, SR, 1.7, 1.8)).toFixed(1),
      after: +db(rms(dd, SR, 2.6, 2.9)).toFixed(1),
      move: e.drone._levelMove ? { from: e.drone._levelMove.from, to: e.drone._levelMove.to, dur: e.drone._levelMove.dur } : null,
    };
    // the turn: −20·log10(0.7) ≈ 3.1 dB under "before" (a jump to 0.25 would be 12 dB, no move at all 0 dB)
    const dipDb = glide.before - glide.dip;
    const pass = glide.ratio <= 1.05 && glide.d2Ratio < 2 && glide.clicks === 0 && glide.held && dipDb > 2.3 && dipDb < 4 &&
      Math.abs(glide.end - glide.before) < 0.5 && glide.midMove && glide.midMove.to === 0.25 && glide.midMove.dur === GLIDE &&
      step.ratio > 3 && drone.clicks === 0 && drone.before - drone.after > 6 && drone.mid < drone.before &&
      drone.mid > drone.after && drone.move && drone.move.dur === GLIDE;
    return { pass, glide, step, dipDb: +dipDb.toFixed(2), drone };
  },

  /**
   * v11-review-fixes R-1: with the sustain pedal held under "hold pedal = sustain + drone swell", drone.gain 0.25 → 1.0
   * by a scene step (setParam {glide}), a fader (setParam) and a song switch (commit + configure) keeps the drone at
   * full (1.0: the swell's target); it used to keep the old ×4 factor and play 4.0 (+12 dB). The effective level
   * (level × bendGain, sampled every 25 ms on the audio clock) never passes 1, the rendered RMS after the move matches
   * the swelled RMS before it, the scene glide has no click, and the reference (drone 1.0, no pedal) is the same level.
   * A pull from 0.5 down to 0.1 under the pedal lands on its own swell (×4 = 0.4), not on the stale ×2 (0.2).
   */
  async pedalSwellLevelMoves() {
    const SW = { seconds: 8, pedal: true };
    const T = 3.5;
    const run = async (how) => {
      const ctx = mkCtx(6.5);
      const e = await mkEngine(ctx);
      await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, { swell: SW }));
      e.drone.configure({ mode: 'synth', gain: { reference: 1, down: 0.5 }[how] ?? 0.25, fade: 0.5 }, { when: 0 });
      e.drone.setKey(0, { when: 0 });
      if (how !== 'reference') e.sustain(true, { when: 0.1 });
      let tok = null;
      if (how === 'song') tok = await e.prepare(patch({ 1: slot('synth', 'warm-pad') }, {}, { swell: SW }));
      const eff = [];
      const effNow = () => e.drone.level.gain.value * e.drone.bendGain.gain.value;
      for (let t = 0.5; t < 6.45; t += 0.025) e.at(t, () => eff.push([t, effNow()]));
      e.at(T, (t) => {
        if (how === 'scene') e.setParam('drone.gain', 1, { when: t, glide: 0.5 });
        else if (how === 'fader') e.setParam('drone.gain', 1, { when: t });
        else if (how === 'down') e.setParam('drone.gain', 0.1, { when: t, glide: 0.5 });
        else if (how === 'song') {
          e.commit(tok, { when: t });
          e.drone.configure({ mode: 'synth', gain: 1, fade: 0.5 }, { when: t }); // same mode: params only
        }
      });
      const d = mono(await ctx.startRendering());
      await settle();
      const after = eff.filter(([t]) => t >= T);
      return {
        before: +db(rms(d, SR, 2.8, T)).toFixed(2),
        after: +db(rms(d, SR, 5.6, 6.4)).toFixed(2),
        effBefore: +eff.filter(([t]) => t > 2.8 && t < T).at(-1)[1].toFixed(4),
        effMax: +Math.max(...after.map(([, v]) => v)).toFixed(4),
        effEnd: +after.at(-1)[1].toFixed(4),
        clicks: clicks(d, SR, T - 0.2, T + 1).length,
      };
    };
    const r = {};
    for (const how of ['reference', 'scene', 'fader', 'song', 'down']) r[how] = await run(how);
    const ok = (x) => x.effBefore > 0.97 && x.effMax <= 1.001 && Math.abs(x.effEnd - 1) < 0.01 &&
      Math.abs(x.after - x.before) < 1 && Math.abs(x.after - r.reference.after) < 1.5 && x.clicks === 0;
    const checks = {
      reference: Math.abs(r.reference.effEnd - 1) < 1e-3,
      scene: ok(r.scene),
      fader: ok(r.fader),
      song: ok(r.song),
      down: r.down.effMax <= 1.001 && Math.abs(r.down.effEnd - 0.4) < 0.01 && r.down.clicks === 0,
    };
    return { pass: Object.values(checks).every(Boolean), checks, ...r };
  },

  /** v11-scenes: setWheel('virtual', v, {glide}) walks the wheel there on the audio clock; a hardware takeover ends it. */
  async sceneWheelGlide() {
    const ctx = mkCtx(3);
    const e = await mkEngine(ctx);
    await use(e, patch({ 0: slot('synth', 'sub-bass', { params: { tri: 0, tone: 1 } }) }, {}, { modWheel: { target: 'slots.0.gain', min: 0, max: 1 } }));
    e.noteOn(57, 120, { when: 0.05 });
    const seen = {};
    e.at(1.0, (t) => e.setWheel('virtual', 0.2, { when: t, glide: 0.5 }));
    e.at(1.25, () => (seen.mid = e.wheel.mod));
    e.at(1.6, () => (seen.end = e.wheel.mod));
    e.at(2.0, (t) => e.setWheel('virtual', 1, { when: t, glide: 0.5 }));
    e.at(2.1, (t) => e.setWheel('virtual', 0.5, { when: t })); // a wheel move mid-glide wins
    e.at(2.7, () => (seen.after = e.wheel.mod));
    const d = (await ctx.startRendering()).getChannelData(0);
    await settle();
    const cl = clicks(d, SR, 0.9, 2.8);
    const pass = Math.abs(seen.mid - 0.6) < 0.08 && Math.abs(seen.end - 0.2) < 1e-9 && Math.abs(seen.after - 0.5) < 1e-9 &&
      cl.length === 0 && e.sounding.has(57);
    return { pass, ...seen, clicks: cl.slice(0, 3) };
  },
};

// ----- real-time suites ------------------------------------------------------------------------------------------
/** Per-test bounds above run.mjs's default (lowres2: offline loop renders run slowly on a loaded 2-CPU box). */
export const timeouts = { 'realtime.droneFreeze': 300000, 'realtime.droneFreezeReuse': 240000, 'realtime.droneFreezeRender': 400000, 'realtime.audioSleep': 180000 };
/**
 * lowres2: gap-free capture of recordTap (mono L+R/2) on the audio thread: every 128-frame block with its render
 * frame, so page stalls leave no holes. `gaps` counts skipped render quanta (a headless Chromium audio-thread glitch,
 * seen now and then even on an idle box; the output skipped those frames too) and `gapAt` lists the hole edges (s,
 * capture-relative) so click counts can leave them out (capClicks).
 * @returns {Promise<{d:Float32Array, t0:number, gaps:number, gapAt:number[]}>}
 */
function capClicks(cap, sr, a, b) {
  return clicks(cap.d, sr, a, b).filter((c) => !cap.gapAt.some((g) => Math.abs(c.t - g) < 0.012));
}
async function captureTapExact(engine, seconds) {
  const ctx = engine.ctx;
  if (!ctx.__rigCap) {
    const CAP = `class RigCapX extends AudioWorkletProcessor {
      constructor() { super(); this.on = true; this.port.onmessage = () => { this.on = false; }; }
      process(inputs) {
        if (!this.on) return false;
        const i = inputs[0];
        const m = new Float32Array(128);
        if (i && i.length) { const L = i[0]; const R = i[1] || i[0]; for (let k = 0; k < L.length; k++) m[k] = 0.5 * (L[k] + R[k]); }
        this.port.postMessage({ f: currentFrame, m }, [m.buffer]);
        return true;
      }
    }
    registerProcessor('rig-cap-x', RigCapX);`;
    ctx.__rigCap = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([CAP], { type: 'text/javascript' })));
  }
  await ctx.__rigCap;
  const node = new AudioWorkletNode(ctx, 'rig-cap-x', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const blocks = [];
  const need = Math.ceil((seconds * ctx.sampleRate) / 128);
  return new Promise((resolve) => {
    node.port.onmessage = (ev) => {
      blocks.push(ev.data);
      if (blocks.length < need) return;
      node.port.onmessage = null;
      node.port.postMessage('stop');
      engine.recordTap.disconnect(node);
      node.disconnect();
      const f0 = blocks[0].f;
      const d = new Float32Array(blocks[blocks.length - 1].f + 128 - f0);
      let gaps = 0;
      const gapAt = [];
      blocks.forEach((b, k) => {
        d.set(b.m, b.f - f0);
        if (k && b.f !== blocks[k - 1].f + 128) {
          gaps++;
          gapAt.push((blocks[k - 1].f + 128 - f0) / ctx.sampleRate, (b.f - f0) / ctx.sampleRate);
        }
      });
      resolve({ d, t0: f0 / ctx.sampleRate, gaps, gapAt });
    };
    engine.recordTap.connect(node);
    node.connect(ctx.destination);
  });
}
function captureTap(engine, seconds) {
  // ScriptProcessor capture of the exact post-clip output (recordTap)
  const ctx = engine.ctx;
  const sp = ctx.createScriptProcessor(4096, 2, 2);
  const chunks = [];
  let n = 0;
  const need = Math.ceil(seconds * ctx.sampleRate);
  return new Promise((resolve) => {
    sp.onaudioprocess = (ev) => {
      const L = ev.inputBuffer.getChannelData(0);
      const R = ev.inputBuffer.getChannelData(1);
      const m = new Float32Array(L.length);
      for (let i = 0; i < L.length; i++) m[i] = 0.5 * (L[i] + R[i]);
      chunks.push(m);
      n += m.length;
      if (n >= need) {
        sp.onaudioprocess = null;
        engine.recordTap.disconnect(sp);
        sp.disconnect();
        const out = new Float32Array(n);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        resolve(out);
      }
    };
    engine.recordTap.connect(sp);
    sp.connect(ctx.destination);
  });
}

// slot EQ (design/eq/AMENDMENT.md): offline.eqIdentity … offline.eqCpu
Object.assign(offline, eqSuites({ SR, mkCtx, mkEngine, slot, patch, use, mono, clicks, db }));
// v11-metronome: the click track (click-suites.mjs)
const CLICK = clickSuites({ SR, mkEngine, db });
Object.assign(offline, CLICK.offline);

export const realtime = {
  async smoke() {
    const e = new AudioEngine({ seed: 3, manifestUrl: MANIFEST });
    await e.start();
    const state = e.ctx.state;
    const t0 = e.ctx.currentTime;
    await use(e, patch({ 0: slot('sampler', 'test-keys'), 1: slot('synth', 'warm-pad', { gain: 0.3 }) }));
    const cap = captureTap(e, 1.6);
    const tOn = e.ctx.currentTime + 0.05;
    e.noteOn(60, 100, { when: tOn });
    e.noteOff(60, { when: tOn + 0.6 });
    const d = await cap;
    const sr = e.ctx.sampleRate;
    let onsetWin = -Infinity;
    for (let t = 0; t < 0.4; t += 0.01) onsetWin = Math.max(onsetWin, db(rms(d, sr, t, t + 0.01)));
    let nan = false;
    for (const x of d) if (!Number.isFinite(x)) { nan = true; break; }
    const buf = new Float32Array(2048);
    e.analyserL.getFloatTimeDomainData(buf);
    const advanced = e.ctx.currentTime > t0;
    const stats = e._debugStats();
    e.dispose();
    return { pass: state === 'running' && advanced && onsetWin > -50 && !nan, state, onsetWindowDb: onsetWin, advanced, latencyMs: e.latencyMs, stats };
  },

  async restart() {
    const e = new AudioEngine({ seed: 9, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    await use(e, patch({ 0: slot('sampler', 'test-keys'), 1: slot('synth', 'warm-pad', { gain: 0.4 }) }, { reverb: { size: 0.4 } }));
    e.drone.configure({ mode: 'synth', gain: 0.5 });
    e.drone.setKey(7);
    e.setParam('slots.1.gain', 0.3);
    const mb = e.cache.decodedMB;
    const oldCtx = e.ctx;
    let fetched = 0;
    const orig = window.fetch;
    window.fetch = (...a) => { fetched++; return orig(...a); };
    await e.restart({ latency: 0.01 });
    window.fetch = orig;
    const cap = captureTap(e, 0.8);
    e.noteOn(60, 100, { when: e.ctx.currentTime + 0.05 });
    const d = await cap;
    const lvl = db(rms(d, e.ctx.sampleRate, 0.2, 0.8));
    const res = {
      newCtx: e.ctx !== oldCtx && oldCtx.state === 'closed',
      slot0: e.slots[0]?.ref.id,
      slot1Gain: e.getParam('slots.1.gain'),
      droneKey: e.drone.key,
      cacheSurvived: e.cache.decodedMB === mb,
      refetchedSamples: fetched,
      levelDb: lvl,
    };
    e.dispose();
    return { pass: res.newCtx && res.slot0 === 'test-keys' && Math.abs(res.slot1Gain - 0.3) < 1e-9 && res.droneKey?.pc === 7 && res.cacheSurvived && fetched <= 1 && lvl > -50, ...res };
  },

  /** #6: IRs are computed off the main thread; prepare resolves with the unit ready; commit and warmed switches set no convolver buffer. */
  async irOffMainThread() {
    const { irStats } = await import('/js/engine/fx.js');
    const e = new AudioEngine({ seed: 11, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const R = e.fx.reverb;
    let sets = 0;
    let setMs = [];
    const onu = R._newUnit.bind(R);
    R._newUnit = (...a) => {
      const t = performance.now();
      const u = onu(...a);
      sets++;
      setMs.push(+(performance.now() - t).toFixed(1));
      return u;
    };
    const P = (size, damp = 0.5, predelay = 0.02) => patch({}, { reverb: { size, damp, predelay } });
    // cold prepare: IR in the worker, unit ready when prepare resolves
    const s0 = { ...irStats };
    const tok = await e.prepare(P(0.62, 0.3));
    const coldReady = R.units.has(R.irKey(0.62, 0.3));
    const setsBefore = sets;
    let t0 = performance.now();
    e.commit(tok);
    const commitMs = +(performance.now() - t0).toFixed(2);
    const commitSets = sets - setsBefore;
    // warmed: preload (idle-time unit), then the switch sets nothing
    await e.preload([P(0.3, 0.6), P(0.85, 0.2)]);
    await R.settled();
    const setsWarm = sets;
    t0 = performance.now();
    const p = e.prepare(P(0.85, 0.2, 0.04));
    const prepareSyncMs = +(performance.now() - t0).toFixed(2);
    const tok2 = await p;
    t0 = performance.now();
    e.commit(tok2);
    const commit2Ms = +(performance.now() - t0).toFixed(2);
    const warmSwitchSets = sets - setsWarm;
    const mainThreadIRs = irStats.sync - s0.sync + irStats.chunked - s0.chunked;
    const workerIRs = irStats.worker - s0.worker;
    const units = R.units.size;
    e.dispose();
    const pass = coldReady && commitSets === 0 && warmSwitchSets === 0 && mainThreadIRs === 0 && workerIRs === 3 && units >= 4;
    return { pass, coldReady, commitSets, warmSwitchSets, mainThreadIRs, workerIRs, units, commitMs, prepareSyncMs, commit2Ms, convolverSetMs: setMs, soft_note: 'convolverSetMs = Chromium ConvolverNode.buffer setter (main thread, unavoidable); only in prepare (cold) or idle callbacks (preload)' };
  },

  /** #2: two key changes 5 ms apart in files mode → only the last key plays afterwards. */
  async droneFilesKeyRace() {
    const e = new AudioEngine({ seed: 5, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const d = e.drone;
    d.attachFiles([
      { name: 'Test Pad - C.wav', url: '/__fixtures/pads/Test%20Pad%20-%20C.wav' },
      { name: 'Test Pad - G.wav', url: '/__fixtures/pads/Test%20Pad%20-%20G.wav' },
    ]);
    d.configure({ mode: 'files', fade: 1 });
    d.setKey(0);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(2500);
    if (d.effectiveMode !== 'files') {
      e.dispose();
      return { pass: true, skipped: 'headless Chromium could not play the WAV fixture' };
    }
    d.setKey(7);
    await wait(5);
    d.setKey(0);
    await wait(3000);
    const audible = d.pool.filter((x) => !x.el.paused && x.gain.gain.value > 0.01).map((x) => x.file?.name);
    e.dispose();
    return { pass: audible.length === 1 && /- C\./.test(audible[0]), audible };
  },

  /** #3: key changes while the pool is busy never hard-cut an audible element. */
  async droneFilesNoHardCut() {
    const e = new AudioEngine({ seed: 6, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const d = e.drone;
    d.attachFiles([
      { name: 'Test Pad - C.wav', url: '/__fixtures/pads/Test%20Pad%20-%20C.wav' },
      { name: 'Test Pad - G.wav', url: '/__fixtures/pads/Test%20Pad%20-%20G.wav' },
    ]);
    d.configure({ mode: 'files', fade: 4 });
    d.setKey(0);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(2500);
    if (d.effectiveMode !== 'files') {
      e.dispose();
      return { pass: true, skipped: 'headless Chromium could not play the WAV fixture' };
    }
    const cuts = [];
    const orig = d._releaseEl.bind(d);
    d._releaseEl = (el) => {
      cuts.push({ gain: +el.gain.gain.value.toFixed(3), playing: !el.el.paused });
      return orig(el);
    };
    for (const k of [7, 0, 7, 0, 7]) {
      d.setKey(k);
      await wait(700);
    }
    await wait(5000);
    const hard = cuts.filter((c) => c.playing && c.gain > 0.05);
    const pool = d.pool.length;
    const audible = d.pool.filter((x) => !x.el.paused && x.gain.gain.value > 0.01).map((x) => x.file?.name);
    e.dispose();
    return { pass: hard.length === 0 && pool <= 6 && audible.length === 1 && /- G\./.test(audible[0]), hardCutsWhileAudible: hard, releases: cuts.length, pool, audible };
  },

  /** #4 + #10: restart keeps the files-mode drone, wheel values/pickup owner and the fade-out state. */
  async restartKeepsState() {
    const e = new AudioEngine({ seed: 8, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await use(e, patch({ 1: slot('synth', 'warm-pad') }, {}, { modWheel: { target: 'slots.1.gain', min: 0, max: 1 } }));
    e.drone.attachFiles([{ name: 'Test Pad - C.wav', url: '/__fixtures/pads/Test%20Pad%20-%20C.wav' }]);
    e.drone.configure({ mode: 'files', fade: 1 });
    e.drone.setKey(0);
    e.setWheel('mod', 0.1);
    await wait(1500);
    const filesOk = e.drone.effectiveMode === 'files';
    e.fadeOutAll(0.2);
    await wait(400);
    await e.restart();
    await wait(1500);
    const after = {
      droneMode: e.drone.effectiveMode,
      wheel: e.wheel.mod,
      padWheelGain: +e.slots[1].strip.wheel.gain.value.toFixed(3),
      fadeGain: +e.fx.fadeGain.gain.value.toFixed(3),
    };
    e.noteOn(60, 100);
    await wait(100);
    after.fadeAfterNote = +e.fx.fadeGain.gain.value.toFixed(3);
    e.noteOff(60);
    // virtual wheel owner survives → hardware must pick up
    e.setWheel('virtual', 0.4);
    await e.restart();
    const ignored = e.setWheel('mod', 0.9) === false;
    const owner = e.wheelValues().owner;
    e.dispose();
    const pass = (!filesOk || after.droneMode === 'files') && Math.abs(after.wheel - 0.1) < 1e-9 && Math.abs(after.padWheelGain - 0.1) < 0.01 && after.fadeGain === 0 && after.fadeAfterNote > 0.99 && ignored && owner === 'virtual';
    return { pass, filesPlayable: filesOk, ...after, pickupAfterRestart: ignored, owner };
  },

  /**
   * v11-memory: a switch while a key is held to a reverb space that isn't built doesn't build it in prepare
   * (conv.buffer = blocks the main thread up to ≈ 400 ms, so a note played meanwhile is that late): the old space
   * keeps playing, and the new unit is built and crossfaded in once the keyboard is quiet. With nothing held the
   * unit is built in prepare as before.
   */
  async reverbDeferWhilePlaying() {
    const e = new AudioEngine({ seed: 11, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const R = e.fx.reverb;
    await use(e, patch({ 0: slot('synth', 'bell') }, { reverb: { size: 0.2, damp: 0.5 } }));
    const oldKey = R.active.key;
    const want = R.irKey(0.9, 0.5);
    e.noteOn(60, 90);
    const t0 = performance.now();
    await use(e, patch({ 0: slot('synth', 'bell') }, { reverb: { size: 0.9, damp: 0.5 } }));
    const switchMs = performance.now() - t0;
    await wait(1200);
    const heldActive = R.active.key;
    const builtWhileHeld = R.units.has(want);
    e.noteOff(60);
    for (let i = 0; i < 60 && R.active.key !== want; i++) await wait(100);
    const afterQuiet = R.active.key;
    // nothing held: built in prepare, active at once
    await use(e, patch({ 0: slot('synth', 'bell') }, { reverb: { size: 0.4, damp: 0.5 } }));
    await wait(1200);
    const quietSwitch = R.active.key === R.irKey(0.4, 0.5);
    const deferred = R.deferredBuilds || 0;
    e.dispose();
    const pass = heldActive === oldKey && !builtWhileHeld && afterQuiet === want && quietSwitch && deferred === 1;
    return { pass, switchMs: Math.round(switchMs), oldKey, heldActive, builtWhileHeld, afterQuiet, quietSwitch, deferred };
  },

  /**
   * v11-reverb-quiet: a reverb build waits for a real pause. A far jump under a held key defers its space; after
   * the release, a tap, the pedal and a controller input (noteInput) each restart the quiet, and the build lands
   * REVERB_QUIET_SEC after the last of them, not at the release (v11-memory built it then). A neighbour warm-up
   * queued at the same time waits REVERB_WARM_QUIET_SEC, counted from that build. A switch with nothing held still
   * builds its own space in prepare (hurrying a waiting warm-up), so it is active at the commit. A held pedal is
   * not a pause (unless latched for 30 s), and a warm-up joined by a deferred switch waits 2 s only while that
   * switch still needs it.
   */
  async reverbQuietGate() {
    const { REVERB_QUIET_SEC, REVERB_WARM_QUIET_SEC } = await import('/js/engine/fx.js');
    const e = new AudioEngine({ seed: 13, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const R = e.fx.reverb;
    const bell = (size, damp = 0.5) => patch({ 0: slot('synth', 'bell') }, { reverb: { size, damp } });
    await use(e, bell(0.2));
    await R.settled();
    const builds = [];
    const onu = R._newUnit.bind(R);
    R._newUnit = (key, ir) => {
      const at = e.ctx.currentTime;
      const u = onu(key, ir);
      builds.push({ key, at, end: e.ctx.currentTime });
      return u;
    };
    const kB = R.irKey(0.9, 0.5); // the far jump's space
    const kC = R.irKey(0.42, 0.3); // a neighbour's (none of them is the engine-start space)
    const kD = R.irKey(0.3, 0.3);
    let lastIn = 0;
    const input = (f) => {
      f();
      lastIn = e.ctx.currentTime;
    };
    input(() => e.noteOn(60, 90));
    await use(e, bell(0.9)); // under a held key: deferred
    await e.preload([bell(0.42, 0.3)], { pin: 'none' }); // a neighbour warm-up starts waiting too
    await wait(500);
    input(() => e.noteOff(60)); // v11-memory built B here (no key held)
    const tRel = lastIn;
    await wait(1000);
    input(() => (e.noteOn(62, 80), e.noteOff(62))); // a short tap
    await wait(1000);
    input(() => e.sustain(true)); // pedal down, no key: still not a pause
    await wait(1000);
    input(() => e.sustain(false));
    await wait(800);
    input(() => e.noteInput()); // the controller's input clock (a fader, a tap, any MIDI message)
    const tLast = lastIn;
    const waitingAtLast = R.quietWaiting.map((x) => `${x.key.split('|')[0]}@${x.quiet}`);
    for (let i = 0; i < 160 && !builds.some((b) => b.key === kC); i++) await wait(100);
    const bB = builds.find((b) => b.key === kB);
    const bC = builds.find((b) => b.key === kC);
    const activeB = R.active?.key === kB;
    const r3 = (x) => (x == null ? null : +x.toFixed(3));
    const out = {
      quietSec: REVERB_QUIET_SEC, warmSec: REVERB_WARM_QUIET_SEC, waitingAtLast,
      deferredAfterRelease: r3(bB && bB.at - tRel), deferredAfterInput: r3(bB && bB.at - tLast),
      warmAfterDeferred: r3(bC && bB && bC.at - bB.end), warmAfterInput: r3(bC && bC.at - tLast),
      buildsBeforeLastInput: builds.filter((b) => b.at < tLast).map((b) => b.key), activeB,
    };
    // a switch with nothing held: its space is built in prepare (a waiting warm-up is hurried), active at commit
    await e.preload([bell(0.3, 0.3)], { pin: 'none' });
    await wait(300);
    out.dWaiting = R.quietWaiting.some((x) => x.key === kD);
    input(() => (e.noteOn(64, 80), e.noteOff(64)));
    await use(e, bell(0.3, 0.3));
    out.quietSwitchActive = R.active?.key === kD;
    out.dBuiltAfterInput = r3(builds.find((b) => b.key === kD)?.at - lastIn);
    out.quietBuilds = R.quietBuilds;
    // the pedal down is not a pause; one held down PEDAL_STUCK_SEC (30 s) no longer counts (a latched pedal)
    e.sustain(true);
    out.quietPedal = e.quietFor();
    e._pedalDownAt -= 31;
    await wait(50);
    out.quietStuckPedal = r3(e.quietFor());
    e.sustain(false);
    // a deferred switch joins a waiting warm-up of its space (2 s wait); once another switch supersedes it, the
    // warm-up is speculative again (6 s)
    const kE = R.irKey(0.62, 0.8);
    const waitOf = (k) => R.quietWaiting.find((x) => x.key === k)?.quiet ?? null;
    await e.preload([bell(0.62, 0.8)], { pin: 'none' });
    await wait(200);
    out.eWarm = waitOf(kE);
    e.noteOn(65, 80);
    await use(e, bell(0.62, 0.8));
    await wait(600); // past the request's 0.3 s debounce
    out.eJoined = waitOf(kE);
    await use(e, bell(0.15, 0.8));
    await wait(200);
    out.eAlone = waitOf(kE);
    e.noteOff(65);
    e.dispose();
    const tol = 0.02;
    const pass = !!bB && !!bC && out.buildsBeforeLastInput.length === 0 &&
      out.deferredAfterInput >= REVERB_QUIET_SEC - tol && out.deferredAfterInput < REVERB_QUIET_SEC + 1 &&
      out.warmAfterDeferred >= REVERB_WARM_QUIET_SEC - tol && out.warmAfterDeferred < REVERB_WARM_QUIET_SEC + 1 &&
      activeB && out.dWaiting && out.quietSwitchActive && out.dBuiltAfterInput < 1 && out.quietBuilds === 2 &&
      out.quietPedal === 0 && out.quietStuckPedal > 0.03 && out.eWarm === REVERB_WARM_QUIET_SEC &&
      out.eJoined === REVERB_QUIET_SEC && out.eAlone === REVERB_WARM_QUIET_SEC;
    return { pass, ...out };
  },

  /** round2-engine M2: the washed reverb size survives restart() (it used to come back at the song's plain size). */
  async washSurvivesRestart() {
    const e = new AudioEngine({ seed: 9, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const route = { modWheel: { target: 'macro.wash', min: 0, max: 1 } };
    await use(e, patch({}, { reverb: { size: 0.3, damp: 0.5 } }, route));
    e.setWheel('mod', 1);
    const want = e.fx.reverb.irKey(0.9, 0.5);
    const settle = async () => {
      for (let i = 0; i < 60 && e.fx.reverb.active?.key !== want; i++) await wait(100);
      return e.fx.reverb.active?.key;
    };
    const before = await settle();
    await e.restart();
    const afterRestart = await settle();
    const targetAfterRestart = e.fx.reverb.targetKey;
    await use(e, patch({}, { reverb: { size: 0.5, damp: 0.5 } }, route));
    const afterSwitch = await settle();
    e.dispose();
    const pass = before === want && afterRestart === want && targetAfterRestart === want && afterSwitch === want;
    return { pass, want, before, afterRestart, targetAfterRestart, afterSwitch };
  },

  async droneFiles() {
    const e = new AudioEngine({ seed: 5, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const warns = [];
    e.addEventListener('warn', (ev) => warns.push(ev.detail.message));
    const n = e.drone.attachFiles([
      { name: 'Test Pad - C.wav', url: '/__fixtures/pads/Test%20Pad%20-%20C.wav' },
      { name: 'Test Pad - G.wav', url: '/__fixtures/pads/Test%20Pad%20-%20G.wav' },
    ]);
    // can this browser play the media at all?
    const probe = document.createElement('audio');
    probe.src = '/__fixtures/pads/Test%20Pad%20-%20C.wav';
    const playable = await new Promise((r) => {
      probe.oncanplay = () => r(true);
      probe.onerror = () => r(false);
      setTimeout(() => r(false), 5000);
    });
    if (!playable) {
      e.dispose();
      return { pass: true, skipped: 'headless Chromium could not load the WAV fixture into <audio>' };
    }
    e.drone.configure({ mode: 'files', gain: 1, fade: 2 });
    e.drone.setKey(0);
    const d = await captureTap(e, 31);
    const sr = e.ctx.sampleRate;
    // started ~0.1–0.5 s after play() + 2 s fade-in; measure from 4 s to 31 s
    const w = minWindowDb(d, sr, 4, 30.9);
    const els = e.drone.pool ? e.drone.pool.filter((x) => x.busy).length : 0;
    const loops = e.drone.pool ? e.drone.pool.reduce((a, x) => a + x.seq, 0) : 0;
    e.dispose();
    return { pass: n === 2 && w.min > -60 && !warns.some((x) => /unavailable|failed/.test(x)), attached: n, minWindowDb: w.min, at: w.at, busyElements: els, elementStarts: loops, warns };
  },

  /**
   * menubar-A (C7, docs/menubar-mode.md): engine.setLowResource. On: the pins become the current song's samples only
   * (the setlist pins are remembered), slotLevel taps are disconnected and stay at 0 while a meter keeps reading, and
   * a 30 s real-time window with neighbour preloads of songs on new reverb sizes builds no IR and no reverb unit (idle
   * warming off); idle units are dropped, and so are the decoded buffers that are no longer pinned (v11-memory). A commit moves the pins to the new song. Off: the remembered pins (plus the
   * current song's) come back, taps and warming work again.
   */
  async lowResource() {
    const { irStats } = await import('/js/engine/fx.js');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const e = new AudioEngine({ seed: 21, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    const R = e.fx.reverb;
    const A = patch({ 0: slot('sampler', 'test-keys'), 1: slot('synth', 'warm-pad', { gain: 0.3 }) }, { reverb: { size: 0.4 } });
    const B = patch({ 0: slot('sampler', 'test-mp3') }, { reverb: { size: 0.8, damp: 0.2 } });
    const C = patch({ 0: slot('sampler', 'test-keys') }, { reverb: { size: 0.95, damp: 0.7 } });
    const D = patch({ 1: slot('synth', 'warm-pad') }, { reverb: { size: 0.15, damp: 0.9 } });
    const urls = (p) => new Set(e._sampleJobs([p]).urls);
    const sameSet = (a, b) => a.size === b.size && [...a].every((u) => b.has(u));
    await use(e, A);
    await e.preload([A, B], { pin: 'replace' }); // the setlist
    await R.settled();
    // the engine-start unit is still crossfading out of A's commit for 0.85 s: an in-flight fade is (rightly) not
    // trimmed, so a fast preload made unitsAtOn 2 (a race in this test, pre-dating idle-cpu; seen 2 in 3 runs)
    for (let i = 0; i < 60 && [...R.units.values()].some((u) => u.state === 'fading'); i++) await wait(50);
    const setPins = new Set(e.cache.pinned);
    const uA = urls(A);
    const uB = urls(B);
    e.slotLevel(0);
    e.slotLevel(1);
    const out = { setPinned: setPins.size, tapsBefore: e.slotTapCount(), unitsBefore: R.units.size };
    let newUnits = 0;
    const onu = R._newUnit.bind(R);
    R._newUnit = (...a) => (newUnits++, onu(...a));
    // ---- on
    const w0 = { ...irStats };
    out.returned = e.setLowResource(true);
    out.pinsCurrentOnly = sameSet(new Set(e.cache.pinned), uA);
    // v11-memory: the evictable buffers (B: a setlist song, unpinned now) are dropped; the playing song's stay
    out.trimmedAtOn = [...uB].every((u) => !e.cache.entries.has(u)) && [...uA].every((u) => e.cache.has(u));
    out.tapsAtOn = e.slotTapCount();
    out.unitsAtOn = R.units.size;
    out.unitStatesAtOn = [...R.units.values()].map((u) => `${u.key}:${u.state}${u.connected ? '+conn' : ''}${u === R.active ? '*' : ''}${R._keep.has(u.key) ? '+keep' : ''}`);
    out.readOn = e.slotLevel(0);
    await e.preload([C, D], { pin: 'add' }); // a neighbour preload in low-resource mode
    out.pinsAfterPreload = sameSet(new Set(e.cache.pinned), uA);
    const t0 = performance.now();
    let maxTaps = 0;
    let reads = 0;
    let taps2s = null;
    while (performance.now() - t0 < 30000) {
      e.slotLevel(0); // a meter that kept reading
      e.slotLevel(1);
      reads++;
      maxTaps = Math.max(maxTaps, e.slotTapCount());
      if (taps2s === null && performance.now() - t0 > 2000) taps2s = e.slotTapCount();
      await wait(250);
    }
    Object.assign(out, { windowReads: reads, maxTaps, taps2s });
    out.idleIRBuilds = irStats.worker - w0.worker + irStats.sync - w0.sync + irStats.chunked - w0.chunked;
    out.idleUnitBuilds = newUnits;
    out.statsOn = (({ lowResource, slotLevelTaps, reverbUnits, pinnedMB }) => ({ lowResource, slotLevelTaps, reverbUnits, pinnedMB }))(e._debugStats());
    // a song switch in low-resource mode: the pins follow the song that plays (its own reverb is built: in use)
    await use(e, B);
    out.pinsFollowCommit = sameSet(new Set(e.cache.pinned), uB);
    // ---- off
    out.returnedOff = e.setLowResource(false);
    const pinsOff = new Set(e.cache.pinned);
    out.pinsRestored = [...setPins].every((u) => pinsOff.has(u)) && [...uB].every((u) => pinsOff.has(u));
    e.slotLevel(0);
    out.tapsAfterOff = e.slotTapCount();
    const w1 = { ...irStats };
    await e.preload([C], { pin: 'none' });
    await R.settled();
    out.warmAfterOff = irStats.worker - w1.worker;
    out.statsOff = e._debugStats().lowResource;
    e.dispose();
    const pass = out.returned === true && out.setPinned > uA.size && out.pinsCurrentOnly && out.tapsBefore === 2 &&
      out.tapsAtOn === 0 && out.readOn?.peak === 0 && out.pinsAfterPreload && out.maxTaps === 0 && out.taps2s === 0 &&
      out.windowReads >= 60 && out.idleIRBuilds === 0 && out.idleUnitBuilds === 0 && out.unitsAtOn <= 1 &&
      out.unitsAtOn < out.unitsBefore && out.statsOn.lowResource === true && out.statsOn.slotLevelTaps === 0 &&
      out.pinsFollowCommit && out.returnedOff === false && out.pinsRestored && out.tapsAfterOff === 1 &&
      out.warmAfterOff === 1 && out.statsOff === false && out.trimmedAtOn;
    return { pass, ...out };
  },

  // idle-cpu #1 (reviews/idle-cpu.md): a slot instrument is connected to its strip only while it plays: armed by a
  // note, disarmed SLOT_IDLE_DISARM_SEC (2 s) after its last voice ended, re-armed (and audible) by the next note;
  // a held note keeps it connected.
  async idleDisarm() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const e = new AudioEngine({ seed: 23, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    await use(e, patch({ 0: slot('synth', 'warm-pad') })); // sustaining (fallback synth: release 3 s)
    const sc = e.slots[0];
    const out = { fresh: sc.armed };
    const level = async () => {
      e.slotLevel(0);
      await wait(250);
      return +e.slotLevel(0).peak.toFixed(4);
    };
    e.noteOn(60, 110);
    out.armedOnNote = sc.armed;
    out.peak1 = await level();
    await wait(3000); // held 3.25 s: stays connected
    out.armedWhileHeld = sc.armed;
    e.noteOff(60);
    const tOff = performance.now();
    let lastLive = tOff;
    while (sc.armed && performance.now() - tOff < 15000) {
      if (sc.inst.liveVoiceCount() > 0) lastLive = performance.now();
      await wait(50);
    }
    out.disarmedAfterMs = Math.round(performance.now() - tOff);
    out.afterLastVoiceMs = Math.round(performance.now() - lastLive); // ≥ SLOT_IDLE_DISARM_SEC (2 s) − one poll
    out.disarmed = !sc.armed;
    e.noteOn(62, 110);
    out.rearmed = sc.armed;
    out.peak2 = await level();
    e.noteOff(62);
    e.dispose();
    const pass = out.fresh === false && out.armedOnNote && out.peak1 > 0.01 && out.armedWhileHeld && out.disarmed &&
      out.afterLastVoiceMs >= 1500 && out.afterLastVoiceMs <= 4000 && out.rearmed && out.peak2 > 0.01;
    return { pass, ...out };
  },
  // idle-cpu #2 (reviews/idle-cpu.md): with no slot connected and the send effects' taps below −100 dBFS, the reverb
  // (active convolver unfed), the delay (loop unreachable) and the chorus sleep; a note wakes all three before it
  // sounds. Against a reference engine whose effects never sleep, the reverb and echo onsets land at the same time
  // (a lost onset would be late by ≥ one poll, 250 ms) and the output has no extra click; 0 live voices at idle.
  async fxIdleSleep() {
    const { FX_IDLE_HOLD_SEC } = await import('/js/engine/fx.js');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // one ScriptProcessor for all three signals (dry mix, reverb return, delay return), so their onsets compare to
    // the sample (separate processors' playbackTime differ by whole render quanta)
    // ci-4: captured on the audio thread (an AudioWorklet posts every 128-frame block with its render frame, as
    // captureTapExact), so a starved main thread (6× throttle; the macos-14 runner) leaves no splice that reads as a
    // click: the old ScriptProcessor capture lost chunks there. One worklet for all three signals keeps their onsets
    // comparable to the sample; `gapAt` lists the edges of any skipped render quanta.
    const capModule = (ctx) => {
      if (!ctx.__rigCapK) {
        const CAP = `class RigCapK extends AudioWorkletProcessor {
          constructor() { super(); this.on = true; this.port.onmessage = () => { this.on = false; }; }
          process(inputs) {
            if (!this.on) return false;
            const i = inputs[0] || [];
            const m = i.map((c) => new Float32Array(c));
            this.port.postMessage({ f: currentFrame, m }, m.map((x) => x.buffer));
            return true;
          }
        }
        registerProcessor('rig-cap-k', RigCapK);`;
        ctx.__rigCapK = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([CAP], { type: 'text/javascript' })));
      }
      return ctx.__rigCapK;
    };
    // (the module is loaded before the capture starts: run() awaits capModule, so the capture is on before the note)
    const grab = (ctx, nodes, sec) => {
      const sr = ctx.sampleRate;
      const k = nodes.length;
      const merge = new ChannelMergerNode(ctx, { numberOfInputs: k });
      nodes.forEach((n, i) => n.connect(merge, 0, i));
      const node = new AudioWorkletNode(ctx, 'rig-cap-k', { numberOfInputs: 1, numberOfOutputs: 1,
        outputChannelCount: [1], channelCount: k, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
      const need = Math.ceil((sec * sr) / 128);
      const blocks = [];
      return new Promise((res) => {
        node.port.onmessage = (ev) => {
          blocks.push(ev.data);
          if (blocks.length < need) return;
          node.port.onmessage = null;
          node.port.postMessage('stop');
          nodes.forEach((x) => x.disconnect(merge));
          merge.disconnect();
          node.disconnect();
          const f0 = blocks[0].f;
          const len = blocks[blocks.length - 1].f + 128 - f0;
          const gapAt = [];
          blocks.forEach((b, j) => {
            if (j && b.f !== blocks[j - 1].f + 128) gapAt.push((blocks[j - 1].f + 128 - f0) / sr, (b.f - f0) / sr);
          });
          const out = [...Array(k).keys()].map((c) => {
            const d = new Float32Array(len);
            for (const b of blocks) if (b.m[c]) d.set(b.m[c], b.f - f0);
            return d;
          });
          out.gapAt = gapAt;
          res(out);
        };
        merge.connect(node);
        node.connect(ctx.destination);
      });
    };
    const run = async (sleepOn) => {
      const e = new AudioEngine({ seed: 29, manifestUrl: MANIFEST, instrumentModules: false });
      await e.start();
      if (!sleepOn) {
        e.fx.wakeAll();
        e.fx._sleep = null; // reference: the always-on graph (as offline renders keep it)
      }
      const ctx = e.ctx;
      const sr = ctx.sampleRate;
      await capModule(ctx);
      const sends = { reverb: 0.6, delay: 0.5, chorus: 0.5 };
      await use(e, patch({ 0: slot('sampler', 'test-keys', { sends }) }, { reverb: { size: 0.1 }, delay: { time: 0.25, feedback: 0.3, sync: 'off' } }));
      const r = {};
      const asleep = () => e._debugStats().fxAsleep.slice().sort().join(',');
      e.noteOn(60, 100);
      await wait(300);
      r.whilePlaying = asleep();
      e.noteOff(60);
      const t0 = performance.now();
      if (sleepOn) while (asleep() !== 'chorus,delay,reverb' && performance.now() - t0 < 25000) await wait(50);
      r.sleptAfterMs = Math.round(performance.now() - t0);
      r.asleep = asleep();
      r.unitConnected = e.fx.reverb.active.connected;
      r.idleVoices = e._debugStats().voices;
      r.idleVoiceNodes = e.slots[0].inst.alloc.liveNodes(); // voice-owned nodes (not the instrument's own 2)
      r.armed = e.slots[0].armed;
      await wait(sleepOn ? 2500 : 7500); // the first note's reverb tail (1.5 s IR) and echoes have rung out
      const cap = grab(ctx, [e.recordTap, e.fx.reverb.output, e.fx.delay.output], 2.5);
      await wait(300);
      const tOn = ctx.currentTime + 0.1;
      e.noteOn(64, 100, { when: tOn });
      r.awakeAfterNoteOn = asleep() === '';
      r.unitConnectedAfterNoteOn = e.fx.reverb.active.connected;
      e.noteOff(64, { when: tOn + 0.4 });
      const caught = await cap;
      const [dry, rev, del] = caught;
      const onset = (d) => {
        for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 1e-4) return i;
        return null;
      };
      const lag = (d) => (onset(d) === null || onset(dry) === null ? null : +(((onset(d) - onset(dry)) / sr) * 1000).toFixed(2));
      r.reverbLagMs = lag(rev); // after the dry onset (predelay + the IR's first tap, minus the catcher's lookahead)
      r.delayLagMs = lag(del);
      const cl = clicks(dry, sr, 0.02, Math.min(2.4, dry.length / sr));
      r.clickAt = cl.map((c) => +((c.t - onset(dry) / sr) * 1000).toFixed(1)); // ms after the dry onset (all)
      // ci-4: not counted: the note's own attack (≤ 1 ms from the dry onset; the detector flags it or not by where
      // the onset falls in its 256-sample blocks: 1 vs 1 here, 1 vs 0 once on the macos-14 runner), and capture holes
      // (±12 ms, as capClicks). A wake click lands at a return's onset (reverb ≈ 17 ms, echo ≈ 244 ms) or later.
      const t1 = onset(dry) === null ? null : onset(dry) / sr;
      const counted = cl.filter((c) => (t1 === null || Math.abs(c.t - t1) > 0.001) &&
        !caught.gapAt.some((g) => Math.abs(c.t - g) < 0.012));
      r.clicks = counted.length;
      r.captureGaps = caught.gapAt.length / 2;
      e.dispose();
      return r;
    };
    const sl = await run(true);
    const ref = await run(false);
    const near = (a, b, tol) => a !== null && b !== null && Math.abs(a - b) <= tol;
    const pass = sl.whilePlaying === '' && sl.asleep === 'chorus,delay,reverb' && sl.unitConnected === false &&
      sl.idleVoices === 0 && sl.idleVoiceNodes === 0 && sl.armed === false && sl.awakeAfterNoteOn &&
      sl.unitConnectedAfterNoteOn && ref.asleep === '' && near(sl.reverbLagMs, ref.reverbLagMs, 0.5) &&
      near(sl.delayLagMs, ref.delayLagMs, 0.5) && sl.clicks <= ref.clicks;
    return { pass, holdSec: FX_IDLE_HOLD_SEC, sleep: sl, reference: ref };
  },

  // idle-cpu #2 (3): drone mode 'off' ends every drone voice (layers faded, voices stopped and disconnected, the
  // drone-osc instruments back in the idle pool, disconnected); the reverb then sleeps too.
  async droneOffNoVoices() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const e = new AudioEngine({ seed: 31, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    await use(e, patch({}));
    e.drone.configure({ mode: 'synth', gain: 0.5, fade: 0.3 });
    e.drone.setKey(2);
    await wait(1200);
    const out = { voicesOn: e._debugStats().voices, reverbAsleepOn: e._debugStats().fxAsleep.includes('reverb') };
    e.drone.setMode('off');
    const t0 = performance.now();
    while (performance.now() - t0 < 8000 && (e._debugStats().voices > 0 || e.drone.layers.length)) await wait(50);
    await wait(400);
    const idle = e.drone._idle;
    out.voicesOff = e._debugStats().voices;
    out.layers = e.drone.layers.length;
    out.idleInstVoices = idle.reduce((n, x) => n + (x.inst.liveVoiceCount?.() || 0), 0);
    out.idleInstNodes = idle.reduce((n, x) => n + (x.inst.alloc?.liveNodes() || 0), 0); // voice-owned nodes
    out.idleInstArmed = idle.some((x) => x.armed);
    const t1 = performance.now();
    while (performance.now() - t1 < 6000 && !e._debugStats().fxAsleep.includes('reverb')) await wait(50);
    out.reverbAsleepOff = e._debugStats().fxAsleep.includes('reverb');
    e.dispose();
    const pass = out.voicesOn > 0 && !out.reverbAsleepOn && out.voicesOff === 0 && out.layers === 0 &&
      out.idleInstVoices === 0 && out.idleInstNodes === 0 && !out.idleInstArmed && out.reverbAsleepOff;
    return { pass, ...out };
  },

  // lowres2 (1): low-resource mode freezes a sounding synth drone into a seamless offline-rendered loop (4 s here):
  // live drone voices end, the reverb goes to sleep, the output level matches the live drone (±1 dB), the seam has
  // no step; a key change goes live and re-renders; low-resource off brings the live synth back.
  async droneFreeze() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms) => {
      const t0 = performance.now();
      while (!fn() && performance.now() - t0 < ms) await wait(50);
      return Math.round(performance.now() - t0);
    };
    const e = new AudioEngine({ seed: 41, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    await use(e, patch({}, { reverb: { size: 0.1 } })); // a short IR keeps the test's renders cheap
    e._setDroneFreezeOptions({ loopSec: 4, prerollSec: 3.5 });
    // output power, both channels (a mono sum weighs the drone's L/R decorrelation, which varies window to window)
    const power = (sec) => new Promise((resolve) => {
      const sp = e.ctx.createScriptProcessor(4096, 2, 1);
      let sum = 0;
      let n = 0;
      const need = Math.ceil(sec * e.ctx.sampleRate);
      sp.onaudioprocess = (ev) => {
        const L = ev.inputBuffer.getChannelData(0);
        const R = ev.inputBuffer.getChannelData(1);
        for (let i = 0; i < L.length; i++) sum += 0.5 * (L[i] * L[i] + R[i] * R[i]);
        n += L.length;
        if (n >= need) {
          sp.onaudioprocess = null;
          e.recordTap.disconnect(sp);
          sp.disconnect();
          resolve(10 * Math.log10(sum / n));
        }
      };
      e.recordTap.connect(sp);
      sp.connect(e.ctx.destination);
    });
    const sr = e.ctx.sampleRate;
    e.drone.configure({ mode: 'synth', gain: 0.5, fade: 0.3 });
    e.drone.setKey(2);
    await wait(3500); // drone-osc attack (2 s) + the reverb filling up
    const out = {};
    out.liveRmsDb = +(await power(6)).toFixed(2);
    out.liveVoices = e.drone.liveVoiceCount();
    // click reference: the live drone through the same capture and detector (a detuned multi-osc drone trips the
    // detector now and then on its own)
    out.liveClicks = capClicks(await captureTapExact(e, 2.5), sr, 0.01, 2.49).length;
    e.setLowResource(true);
    // ≥ 5 s on (the brief), longer only when the render is slow (a loaded box): frozen and the live voices ended
    out.frozenAfterMs = await until(() => e._debugStats().droneFrozen && e.drone.liveVoiceCount() === 0 && !e.drone.layers.length, 40000);
    if (out.frozenAfterMs < 5000) await wait(5000 - out.frozenAfterMs);
    let st = e._debugStats();
    out.frozen = st.droneFrozen;
    out.loopSec = st.droneLoopSec;
    out.renderMs = st.droneRenderMs;
    out.seam = st.droneSeam;
    out.freezeMB = st.droneFreezeMB;
    out.frozenVoices = e.drone.liveVoiceCount();
    out.layers = e.drone.layers.length;
    out.reverbSleepMs = await until(() => e._debugStats().fxAsleep.includes('reverb'), 6000);
    out.reverbAsleep = e._debugStats().fxAsleep.includes('reverb');
    out.frozenRmsDb = +(await power(4)).toFixed(2); // one whole loop
    // gap-free capture (AudioWorklet, frame-stamped blocks): a ScriptProcessor drops input when a loaded box stalls
    // the page, and each hole reads as a click
    const fr = await captureTapExact(e, 4.6); // > one loop: the wrap plays inside the capture
    out.captureGaps = fr.gaps;
    out.rmsDiffDb = +(out.frozenRmsDb - out.liveRmsDb).toFixed(2);
    out.frozenClicks = capClicks(fr, sr, 0.01, 4.59).length; // reported next to liveClicks
    // the realtime wrap (loop start + k·loopSec): no click within ±20 ms of it
    {
      const fz = e.drone.frozen;
      const wraps = [];
      for (let k = Math.ceil((fr.t0 - fz.t0) / fz.loopSec); fz.t0 + k * fz.loopSec < fr.t0 + 4.6; k++) {
        if (k > 0) wraps.push(fz.t0 + k * fz.loopSec - fr.t0);
      }
      out.wrapsCaptured = wraps.length;
      out.wrapClicks = capClicks(fr, sr, 0.01, 4.59).filter((c) => wraps.some((w) => Math.abs(c.t - w) < 0.02)).length;
    }
    // the loop itself, played twice (so the wrap is inside): no click anywhere, the seam included
    {
      const b = e.drone.frozen.src.buffer;
      const L = b.getChannelData(0);
      const R = b.getChannelData(1);
      const m = new Float32Array(L.length * 2);
      for (let i = 0; i < L.length; i++) m[i] = m[i + L.length] = 0.5 * (L[i] + R[i]);
      out.loopClicks = clicks(m, sr, 0.01, m.length / sr).length;
    }
    // key change: goes through the live synth at once, then freezes again (debounce 2 s after the fade)
    const r0 = st.droneRenders;
    e.drone.setKey(4);
    out.liveAfterKeyChange = await until(() => e.drone.liveVoiceCount() > 0, 2000) < 2000;
    out.rerenderMs = await until(() => {
      const s2 = e._debugStats();
      return s2.droneRenders > r0 && s2.droneFrozen && e.drone.frozen && e.drone.frozen.sig.pc === 4;
    }, 20000);
    st = e._debugStats();
    out.rerendered = st.droneRenders > r0 && st.droneFrozen && e.drone.frozen?.sig.pc === 4;
    await until(() => e.drone.liveVoiceCount() === 0, 6000);
    out.frozenVoicesAfterKey = e.drone.liveVoiceCount();
    // a level change is applied live (post-loop), no re-render
    const r1 = st.droneRenders;
    e.setParam('drone.gain', 0.4);
    await wait(2800);
    out.levelNoRerender = e._debugStats().droneRenders === r1;
    // low-resource off: live synth back, loop gone
    e.setLowResource(false);
    out.thawMs = await until(() => !e.drone.frozen && !e.drone._fzOut.length && e.drone.liveVoiceCount() > 0, 8000);
    st = e._debugStats();
    out.frozenAfterOff = st.droneFrozen;
    out.voicesAfterOff = e.drone.liveVoiceCount();
    out.fzOut = e.drone._fzOut.length;
    out.reverbAwakeAfterOff = !e._debugStats().fxAsleep.includes('reverb');
    e.dispose();
    const pass = out.liveVoices > 0 && out.frozen === true && out.loopSec === 4 && out.frozenVoices === 0 &&
      out.layers === 0 && out.seam && out.seam.ok && out.reverbAsleep && Math.abs(out.rmsDiffDb) <= 1 &&
      out.loopClicks === 0 && out.wrapsCaptured >= 1 && out.wrapClicks === 0 && out.liveAfterKeyChange && out.rerendered && out.frozenVoicesAfterKey === 0 &&
      out.levelNoRerender && out.frozenAfterOff === false && out.voicesAfterOff > 0 && out.fzOut === 0 &&
      out.reverbAwakeAfterOff;
    return { pass, ...out };
  },

  // lowres2 (1): the offline loop render: a 30 s loop's render time (real drone-osc), ≤ 12 MB, seam check, and
  // determinism (same inputs → the same loop within 1e-5).
  async droneFreezeRender() {
    const { renderDroneLoop, freezeLoopFrames, FREEZE_MAX_BYTES } = await import('/js/engine/drone-freeze.js');
    const { Drone } = await import('/js/engine/drone.js');
    const e = new AudioEngine({ seed: 47, manifestUrl: MANIFEST });
    await e.start();
    await use(e, patch({}));
    const sr = e.ctx.sampleRate;
    const env = e._droneFreezeEnv();
    const base = {
      DroneClass: Drone, registry: e.registry, seed: 47, sampleRate: sr, key: { pc: 7, minor: false },
      params: { brightness: 0.5, movement: 0.3, width: 0.7 }, trimDb: e.drone.trimDb || 0,
      reverb: { ir: env.ir, predelay: env.predelay, wet: env.wet },
    };
    const out = { sr, realSynth: !!e.registry.synthModuleLoaded, wet: +env.wet.toFixed(3) };
    const r30 = await renderDroneLoop({ ...base, loopSec: 30 });
    out.render30 = { renderMs: Math.round(r30.renderMs), buildMs: Math.round(r30.buildMs), renderSec: +r30.renderSec.toFixed(2), loopSec: +r30.loopSec.toFixed(3), MB: +(r30.bytes / 1048576).toFixed(2), seam: r30.seam };
    let rmsL = 0;
    const L = r30.buffer.getChannelData(0);
    for (let i = 0; i < L.length; i++) rmsL += L[i] * L[i];
    out.render30.rmsDb = +db(Math.sqrt(rmsL / L.length)).toFixed(1);
    out.cap48 = +((freezeLoopFrames(48000, 30) * 8) / 1048576).toFixed(2);
    out.cap96 = +((freezeLoopFrames(96000, 30) * 8) / 1048576).toFixed(2);
    const a = await renderDroneLoop({ ...base, loopSec: 2, prerollSec: 1 });
    const b = await renderDroneLoop({ ...base, loopSec: 2, prerollSec: 1 });
    let maxDiff = 0;
    for (let c = 0; c < 2; c++) {
      const x = a.buffer.getChannelData(c);
      const y = b.buffer.getChannelData(c);
      for (let i = 0; i < x.length; i++) maxDiff = Math.max(maxDiff, Math.abs(x[i] - y[i]));
    }
    out.determinismMaxDiff = maxDiff;
    out.seam3 = a.seam;
    e.dispose();
    const pass = r30.seam.ok && a.seam.ok && r30.bytes <= FREEZE_MAX_BYTES && out.cap96 <= 12 && maxDiff <= 1e-5 &&
      out.render30.rmsDb > -60;
    return { pass, ...out };
  },

  // lowres2-critic #1, #2: low-resource off → on with nothing changed reuses the kept loop (no render; a toggle storm
  // renders at most once, one render at a time), and a re-render of the same voicing starts in step with the playing
  // loop and crossfades linearly (no beating: the random-offset equal-power swap dipped −3 … −8 dB mid-swap).
  async droneFreezeReuse() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms) => {
      const t0 = performance.now();
      while (!fn() && performance.now() - t0 < ms) await wait(20);
      return Math.round(performance.now() - t0);
    };
    const e = new AudioEngine({ seed: 45, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    await use(e, patch({}, { reverb: { size: 0.1 } }));
    e._setDroneFreezeOptions({ loopSec: 4, prerollSec: 3.5, debounceSec: 0 });
    e.drone.configure({ mode: 'synth', gain: 0.5, fade: 0.3 });
    e.drone.setKey(4);
    await wait(3000);
    const d = e.drone;
    const settled = () => d.frozen && !d._fzOut.length && !d._fz.pendingSig && !d._fz.rendering && !d.layers.length;
    // count offline renders started (the freeze renders) and the most running at once
    const P = OfflineAudioContext.prototype;
    const orig = P.startRendering;
    const m = { started: 0, running: 0, max: 0 };
    P.startRendering = function () {
      m.started++;
      m.max = Math.max(m.max, ++m.running);
      const p = orig.call(this);
      p.finally(() => m.running--);
      return p;
    };
    const out = {};
    try {
      e.setLowResource(true);
      out.firstFreezeMs = await until(settled, 40000);
      out.firstRenders = m.started;
      // popover-style churn: off / on 4 times, 300 ms apart (inside the thaw's 1.5 s lead: the loop is kept, nothing
      // audible changes), then off for 4 s (a real thaw) and on again (the kept loop comes back without a render)
      m.max = 0;
      const s0 = m.started;
      await wait(1000);
      const churnCap = captureTapExact(e, 9.5);
      await wait(4300); // one whole loop first: the reference range
      for (let i = 0; i < 4; i++) {
        e.setLowResource(false);
        await wait(300);
        e.setLowResource(true);
        await wait(300);
      }
      out.unthawed = e._debugStats().droneFreezeReused;
      out.voicesAfterChurn = await until(() => d.liveVoiceCount() === 0 && !d.layers.length, 3000) < 3000;
      {
        const c = await churnCap;
        const sr = e.ctx.sampleRate;
        const lv = (a) => {
          let q = 0;
          const i0 = Math.floor(a * sr);
          const i1 = Math.min(c.d.length, i0 + Math.floor(0.25 * sr));
          for (let i = i0; i < i1; i++) q += c.d[i] * c.d[i];
          return 10 * Math.log10(q / Math.max(1, i1 - i0) + 1e-30);
        };
        const rng = (a0, a1) => {
          const v = [];
          for (let a = a0; a + 0.25 <= a1; a += 0.25) if (!c.gapAt.some((g) => g > a - 0.01 && g < a + 0.26)) v.push(lv(a));
          return [Math.min(...v), Math.max(...v)];
        };
        const [s0min, s0max] = rng(0.05, 4.2);
        const [cmin, cmax] = rng(4.3, 9.4);
        out.churnDipDb = +(cmin - s0min).toFixed(2);
        out.churnBumpDb = +(cmax - s0max).toFixed(2);
      }
      e.setLowResource(false);
      await until(() => !d.frozen && !d._fzOut.length && d.liveVoiceCount() > 0, 8000);
      e.setLowResource(true);
      out.churnSettleMs = await until(() => settled() && m.running === 0, 40000);
      out.churnRenders = m.started - s0;
      out.churnMaxConcurrent = m.max;
      out.reused = e._debugStats().droneFreezeReused;
      out.fzOut = d._fzOut.length;
      out.voices = d.liveVoiceCount();
      // aligned swap: a tiny brightness change re-renders; the new loop starts at the old loop's position
      const old = d.frozen;
      const r0 = d._fz.renders;
      const cap = captureTapExact(e, 8);
      await wait(4200); // one whole loop first: its quietest 100 ms window is the reference
      e.setParam('drone.brightness', 0.505);
      await until(() => d._fz.renders > r0, 20000);
      const nu = d.frozen;
      out.alignedPhaseErr = nu && old ? +Math.abs(((nu.t0 - old.t0) % nu.loopSec + nu.loopSec + 0.5 * nu.loopSec) % nu.loopSec - 0.5 * nu.loopSec).toFixed(6) : null;
      out.linearFade = !!(nu && nu.fade.lin);
      const c = await cap;
      const sr = e.ctx.sampleRate;
      const w = (a) => {
        let q = 0;
        const i0 = Math.floor(a * sr);
        const i1 = Math.min(c.d.length, i0 + Math.floor(0.1 * sr));
        for (let i = i0; i < i1; i++) q += c.d[i] * c.d[i];
        return 10 * Math.log10(q / Math.max(1, i1 - i0) + 1e-30);
      };
      const minOver = (a0, a1) => {
        let min = Infinity;
        for (let a = a0; a + 0.1 <= a1; a += 0.1) {
          if (c.gapAt.some((g) => g > a - 0.01 && g < a + 0.11)) continue;
          min = Math.min(min, w(a));
        }
        return min;
      };
      out.swapDipDb = +(minOver(4.1, 7.9) - minOver(0.05, 4.05)).toFixed(2); // vs the quietest window of a whole loop
      await until(settled, 10000);
      out.fzOutAfter = d._fzOut.length;
    } finally {
      P.startRendering = orig;
    }
    e.dispose();
    const pass = out.firstRenders === 1 && out.churnRenders === 0 && out.churnMaxConcurrent <= 1 && out.unthawed >= 4 &&
      out.voicesAfterChurn && Math.abs(out.churnDipDb) <= 1.5 && out.churnBumpDb <= 1.5 && out.reused >= 5 &&
      out.fzOut === 0 && out.voices === 0 && out.alignedPhaseErr !== null && out.alignedPhaseErr < 1e-3 && out.linearFade &&
      out.swapDipDb >= -1.5 && out.fzOutAfter === 0;
    return { pass, ...out };
  },

  // lowres2 (2): audio sleep through the real controller (store audioSleepSec = 2, MIDI via MidiInput._inject, the
  // real document for keys, a mini bus for the popover): suspended after ~2 s of silence with no input; a MIDI noteOn
  // wakes it and the note sounds (latency reported, no click vs an awake note); a keydown alone wakes it without a
  // note; recording prevents sleep; the popover's hello counts as input; status.audio 'asleep' is published.
  // lowres2-scope (Ryan 2026-09-30): only in low-resource mode. Step 0: normal play never sleeps; then low-resource
  // on (the idle window counts from there); step 5: hello is NOT input (lowres2-critic R2) but a real command is;
  // step 5c: leaving low-resource wakes at once and normal play stays awake.
  async audioSleep() {
    const { createController } = await import('/js/controller.js');
    const { createStore, memoryStorage } = await import('/js/store.js');
    const { MidiInput } = await import('/js/midi.js');
    const { createBus, stateError } = await import('/js/shared/bus.js');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms) => {
      const t0 = performance.now();
      while (!fn() && performance.now() - t0 < ms) await wait(20);
      return Math.round(performance.now() - t0);
    };
    const e = new AudioEngine({ seed: 43, manifestUrl: MANIFEST, instrumentModules: false });
    await e.start();
    await use(e, patch({ 0: slot('sampler', 'test-keys') }));
    const sr = e.ctx.sampleRate;
    const store = createStore({ storage: memoryStorage(), seed: false, requestIdle: null, warn: () => {} });
    store.set('settings.audioSleepSec', 2);
    const midi = new MidiInput({ nav: null, warn: () => {} });
    const recorder = Object.assign(new EventTarget(), { isRecording: false });
    const setRec = (on) => {
      recorder.isRecording = on;
      recorder.dispatchEvent(new CustomEvent('state', { detail: { state: on ? 'recording' : 'idle' } }));
    };
    const ctl = createController({
      store, engine: e, midi, recorder, doc: document, win: window, nav: null, rig: null, locks: null,
      heartbeat: false, indexedDB: null, watchdogMs: 200, autoRestart: false,
    });
    await ctl.start();
    const mini = createBus({ role: 'mini', hello: false });
    const states = [];
    mini.subscribe((st) => states.push(st));
    let awakeAt = null;
    e.addEventListener('sleep', (ev) => {
      if (ev.detail.state === 'awake') awakeAt = performance.now();
    });
    const out = { busTransport: ctl.bus && ctl.bus.transport };
    const asleep = () => e.sleepState === 'asleep';
    // 0. normal play (low-resource off): never sleeps, however long idle
    await wait(3500);
    out.normalNeverSlept = e.sleepState === 'awake' && e._sleepS.sleeps === 0 && !ctl._sleepDebug().lowResource;
    store.set('settings.lowResource', true);
    await until(() => ctl.status.lowResource === true, 2000);
    out.lowResOn = ctl.status.lowResource === true;
    // 1. low-resource, silence, no input → asleep audioSleepSec after low-resource turned on
    const tIdle = Math.max(ctl._sleepDebug().lastInputAt, ctl._sleepDebug().lowResSince);
    out.sleptMs = await until(asleep, 9000);
    out.sleptAfterInputMs = Date.now() - tIdle;
    out.ctxState = e.ctx.state;
    out.statusAudio = ctl.status.audio;
    out.stateAudio = ctl.menuBarState().audio;
    out.stateValid = stateError(ctl.menuBarState()) === null;
    await wait(400);
    out.busAsleep = states.some((s) => s.audio === 'asleep');
    // 2. a MIDI noteOn wakes it; the note is queued and sounds
    // capture of recordTap on the audio thread (AudioWorklet): every 128-frame block with its exact render frame, so
    // the stream has no holes when the page stalls (a ScriptProcessor drops input then, and its playbackTime labels
    // are not frame-exact) and times are exact. `gaps` counts missing blocks (0 by construction; checked anyway).
    const CAP = `class RigCap extends AudioWorkletProcessor {
      constructor() { super(); this.on = true; this.port.onmessage = () => { this.on = false; }; }
      process(inputs) {
        if (!this.on) return false;
        const i = inputs[0];
        const m = new Float32Array(128);
        if (i && i.length) { const L = i[0]; const R = i[1] || i[0]; for (let k = 0; k < L.length; k++) m[k] = 0.5 * (L[k] + R[k]); }
        this.port.postMessage({ f: currentFrame, m }, [m.buffer]);
        return true;
      }
    }
    registerProcessor('rig-cap', RigCap);`;
    await e.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([CAP], { type: 'text/javascript' })));
    const grab = (sec) => {
      const node = new AudioWorkletNode(e.ctx, 'rig-cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const blocks = [];
      const need = Math.ceil((sec * sr) / 128);
      return {
        done: new Promise((res) => {
          node.port.onmessage = (ev) => {
            blocks.push(ev.data);
            if (blocks.length < need) return;
            node.port.onmessage = null;
            node.port.postMessage('stop');
            e.recordTap.disconnect(node);
            node.disconnect();
            const f0 = blocks[0].f;
            const d = new Float32Array(blocks[blocks.length - 1].f + 128 - f0);
            let gaps = 0;
            const gapAt = []; // CI-1: [from, to] s from the capture start, so an attempt can tell where a hole is
            blocks.forEach((b, k) => {
              d.set(b.m, b.f - f0);
              if (k && b.f !== blocks[k - 1].f + 128) {
                gaps++;
                gapAt.push([(blocks[k - 1].f + 128 - f0) / sr, (b.f - f0) / sr]);
              }
            });
            res({ d, t0: f0 / sr, gaps, gapAt });
          };
          e.recordTap.connect(node);
          node.connect(e.ctx.destination);
        }),
      };
    };
    const onsetOf = (d, floor = 1e-3) => {
      for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > floor) return i;
      return null;
    };
    // A MIDI wake + an awake reference note, up to 3 times (a loaded 2-CPU box can stall the page for a second
    // between the flush and the note; the best attempt is kept, every attempt reported)
    const attempt = async () => {
      const r = {};
      if (!asleep()) r.sleptMs = await until(asleep, 9000);
      const g1 = grab(1.2);
      awakeAt = null;
      const tMsg = performance.now();
      midi._inject([0x90, 60, 100]);
      r.stateAfterMsg = e.sleepState; // 'waking': resume pending, the note queued
      r.queuedAtMsg = e._sleepS.queue.length;
      await until(() => awakeAt !== null, 3000);
      r.msgToPlayMs = awakeAt === null ? null : +(awakeAt - tMsg).toFixed(1);
      r.lastWake = e._debugStats().lastWake;
      await wait(500);
      midi._inject([0x80, 60, 0]);
      const c1 = await g1.done;
      const on1 = onsetOf(c1.d);
      r.noteSounded = on1 !== null;
      // exact render times (worklet capture): the onset after the note's scheduled time (the output chain: catcher
      // lookahead, sampler start), then message → sound = (message → flush) + lead + that
      r.onsetAfterSchedMs = on1 === null ? null : +((c1.t0 + on1 / sr - r.lastWake.at) * 1000).toFixed(2);
      r.wakeAddedMs = r.msgToPlayMs === null ? null : +(r.msgToPlayMs + r.lastWake.leadMs).toFixed(1);
      r.wakeTotalMs = r.wakeAddedMs === null || on1 === null ? null : +(r.wakeAddedMs + r.onsetAfterSchedMs).toFixed(1);
      r.wakeClicks = on1 === null ? null : clicks(c1.d, sr, Math.max(0.002, on1 / sr - 0.05), Math.min(c1.d.length / sr, on1 / sr + 0.4)).length;
      // reference: the same note while awake
      await wait(600);
      const g2 = grab(1.0);
      await wait(30);
      const tRef = e.ctx.currentTime;
      midi._inject([0x90, 60, 100]);
      await wait(400);
      midi._inject([0x80, 60, 0]);
      const c2 = await g2.done;
      const on2 = onsetOf(c2.d);
      // awake: noteOn at currentTime → sound (the render runs a device buffer ahead of currentTime, so this includes it)
      r.awakeTotalMs = on2 === null ? null : +((c2.t0 + on2 / sr - tRef) * 1000).toFixed(1);
      r.wakeVsAwakeMs = r.wakeTotalMs === null || r.awakeTotalMs === null ? null : +(r.wakeTotalMs - r.awakeTotalMs).toFixed(1);
      r.refClicks = on2 === null ? null : clicks(c2.d, sr, Math.max(0.002, on2 / sr - 0.05), Math.min(c2.d.length / sr, on2 / sr + 0.4)).length;
      r.gaps = c1.gaps + c2.gaps;
      // CI-1: a hole (missing render blocks, a loaded box) only spoils what is read around it. The verdict reads the
      // onset and the click window [onset − 50 ms, onset + 400 ms] of each capture, so only a hole there (or before
      // the first onset found, which may then be the hole's end) voids the attempt. The macos-14 runner had a hole in
      // its first attempt and spent its three attempts (2026-09-30 run).
      const holeIn = (c, on) =>
        on === null || c.gapAt.some(([a, b]) => a < on / sr + 0.4 && b > Math.max(0, on / sr - 0.05));
      r.gapsInWindow = (r.noteSounded ? +holeIn(c1, on1) : 0) + (on2 !== null ? +holeIn(c2, on2) : 0);
      // CI-1: lastWake.ms is the platform's own ctx.resume() (engine.wake awaits only that before it schedules the
      // note): 5–9 ms on the Mac and here, but 72–94 ms on the device-less, 5–7× slower macos-14 runner, which no
      // app could fit in 80 ms. Only resume time beyond WAKE_RESUME_NOMINAL_MS is the platform's; everything else
      // (message → wake, the lead, the output chain) still counts, so on a normal box the bound is the same 80 ms.
      r.resumeExcessMs = r.lastWake ? +Math.max(0, r.lastWake.ms - WAKE_RESUME_NOMINAL_MS).toFixed(1) : 0;
      r.ok = r.gapsInWindow === 0 && r.stateAfterMsg === 'waking' && r.queuedAtMsg >= 1 && r.noteSounded &&
        r.wakeTotalMs !== null && r.wakeTotalMs - r.resumeExcessMs <= 80 && r.wakeClicks <= r.refClicks;
      return r;
    };
    out.midiWake = [];
    for (let k = 0; k < 3; k++) {
      const r = await attempt();
      out.midiWake.push(r);
      if (r.ok) break;
    }
    const best = out.midiWake.find((r) => r.ok) || out.midiWake[out.midiWake.length - 1];
    Object.assign(out, { stateAfterMsg: best.stateAfterMsg, queuedAtMsg: best.queuedAtMsg, noteSounded: best.noteSounded,
      wakeAddedMs: best.wakeAddedMs, wakeTotalMs: best.wakeTotalMs, awakeTotalMs: best.awakeTotalMs,
      wakeVsAwakeMs: best.wakeVsAwakeMs, resumeExcessMs: best.resumeExcessMs, midiWakeOk: best.ok });
    // 3. asleep again, then a keydown alone wakes it without a note
    out.sleptAgainMs = await until(asleep, 9000);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'F13', key: 'F13', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { code: 'F13', key: 'F13', bubbles: true }));
    out.keyWakeMs = await until(() => e.sleepState === 'awake', 2000);
    out.keyWoke = e.sleepState === 'awake';
    out.keyWakeQueued = e._debugStats().lastWake?.queued;
    out.keyWakeVoices = e._debugStats().voices;
    await wait(300);
    out.statusAfterKeyWake = ctl.status.audio;
    // 4. recording prevents sleep
    setRec(true);
    await wait(3500);
    out.recordingStayedAwake = e.sleepState === 'awake';
    setRec(false);
    out.sleptAfterRecMs = await until(asleep, 9000);
    // 5. lowres2-critic R2: the popover's hello (opening, asking for state) is NOT input: no wake; a real command is
    const nHello = states.length;
    mini.command({ type: 'hello' });
    await wait(600);
    out.helloStayedAsleep = e.sleepState === 'asleep';
    out.helloReplied = states.length > nHello;
    mini.command({ type: 'record', on: false }); // a real command that changes nothing (not recording)
    out.cmdWakeMs = await until(() => e.sleepState === 'awake', 2000);
    out.cmdWoke = e.sleepState === 'awake';
    out.cmdKind = ctl._sleepDebug().lastInputKind;
    // 5b. (lowres2-critic #4) a held sustain pedal with no notes keeps it awake; its release starts the clock
    midi._inject([0xb0, 64, 127]);
    await wait(3000);
    out.pedalHeldAwake = e.sleepState === 'awake';
    out.pedalBlocker = e.sleepBlockers().includes('pedal');
    const tRel = performance.now();
    midi._inject([0xb0, 64, 0]);
    await until(asleep, 9000);
    out.sleptAfterPedalMs = Math.round(performance.now() - tRel);
    // 5c. lowres2-scope: leaving low-resource wakes at once (no input needed); normal play then stays awake
    const tLeave = performance.now();
    store.set('settings.lowResource', false);
    out.leaveWakeMs = (await until(() => e.sleepState === 'awake', 2000)) || Math.round(performance.now() - tLeave);
    out.leaveWoke = e.sleepState === 'awake' && ctl.status.audio === 'running';
    await wait(3000);
    out.normalStaysAwake = e.sleepState === 'awake';
    // 6. sleep / wake ramps are click-free on a drone peaking at −6 dBFS at the output (engine-level, forced): the
    // master volume is scaled so the captured peak reads 0.5
    ctl.dispose();
    mini.close();
    e.drone.configure({ mode: 'synth', gain: 0.5, fade: 0.2 });
    e.drone.setKey(9);
    await wait(2800);
    {
      const c0 = await grab(1.0).done;
      const p0 = peakAbs(c0.d, sr, 0, c0.d.length / sr);
      if (p0 > 0) e.setParam('master.volume', Math.min(2, (e.getParam('master.volume') ?? 0.5) * (0.5 / p0)));
      await wait(600);
    }
    const rampTest = async () => {
      const r = {};
      const g3 = grab(1.6);
      await wait(500);
      const sleepP = e.sleep();
      const rampT = e._sleepS.ramp.t;
      await sleepP;
      r.forcedAsleep = e.sleepState === 'asleep' && e.ctx.state === 'suspended';
      await wait(300);
      await e.wake();
      const wakeT = e._sleepS.ramp.t;
      const c3 = await g3.done;
      const idx = (t) => Math.round((t - c3.t0) * sr);
      const maxD = (a, b) => {
        let m = 0;
        for (let i = Math.max(1, a); i < Math.min(c3.d.length, b); i++) m = Math.max(m, Math.abs(c3.d[i] - c3.d[i - 1]));
        return m;
      };
      // wide windows: the capture's playbackTime labels are offset from the render time by the processor's buffering
      const i0 = idx(rampT) - Math.round(0.1 * sr);
      const i1 = idx(wakeT) + Math.round(0.3 * sr);
      r.gaps = c3.gaps;
      r.droneRmsDb = +db(rms(c3.d, sr, 0.05, i0 / sr - 0.02)).toFixed(1);
      r.dronePeak = +peakAbs(c3.d, sr, 0.05, i0 / sr - 0.02).toFixed(3);
      r.dronePeakDbfs = +db(r.dronePeak).toFixed(1);
      r.steadyMaxDelta = +maxD(idx(c3.t0 + 0.05), i0).toFixed(4);
      r.rampMaxDelta = +maxD(i0, i1).toFixed(4); // sleep ramp, suspend, resume, wake ramp
      r.rampClicks = clicks(c3.d, sr, Math.max(0.01, i0 / sr), Math.min(c3.d.length / sr - 0.01, i1 / sr)).length;
      r.ok = r.gaps === 0 && r.forcedAsleep && r.rampMaxDelta <= 0.02 && r.rampClicks === 0 && r.dronePeakDbfs >= -7.5;
      return r;
    };
    out.ramps = [];
    for (let k = 0; k < 3; k++) {
      const r = await rampTest();
      out.ramps.push(r);
      if (r.ok || r.gaps === 0) break; // a gap-free capture is a verdict; a gap is retried
      await wait(300);
    }
    const rb = out.ramps[out.ramps.length - 1];
    Object.assign(out, { forcedAsleep: rb.forcedAsleep, rampMaxDelta: rb.rampMaxDelta, rampClicks: rb.rampClicks, rampGaps: rb.gaps });
    e.dispose();
    const pass = out.sleptMs < 9000 && out.sleptAfterInputMs >= 2000 && out.sleptAfterInputMs <= 4500 &&
      out.ctxState === 'suspended' && out.statusAudio === 'asleep' && out.stateAudio === 'asleep' && out.stateValid &&
      out.busAsleep && out.midiWakeOk &&
      out.sleptAgainMs < 9000 && out.keyWoke && out.keyWakeQueued === 0 && out.keyWakeVoices === 0 &&
      out.statusAfterKeyWake === 'running' && out.recordingStayedAwake && out.sleptAfterRecMs < 9000 &&
      out.normalNeverSlept && out.lowResOn && out.helloStayedAsleep && out.helloReplied && out.cmdWoke &&
      out.cmdKind === 'bus' && out.leaveWoke && out.leaveWakeMs < 500 && out.normalStaysAwake && out.pedalHeldAwake && out.pedalBlocker && out.sleptAfterPedalMs >= 1800 &&
      out.sleptAfterPedalMs <= 4500 && out.forcedAsleep && out.rampGaps === 0 && out.rampMaxDelta <= 0.02 &&
      out.rampClicks === 0;
    return { pass, ...out };
  },
};
Object.assign(realtime, CLICK.realtime);
