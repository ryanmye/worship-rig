// shared/velocity-cal.js TOUCH2 (D48): the shape sliders over the points (monotone, the identity when unset), the
// simplified Pianoteq export, key balance (clamped, never silent by itself), Even out on synthetic uneven boards,
// Fixed, the compiled keyboard and the curve library's validation. Pure node:test, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../../../app/js/shared/velocity-cal.js';
import { mulberry32 } from '../../../app/js/shared/prng.js';

const FP10 = C.parseVelocity('Velocity = [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127]').curve;
const FIT = C.parseVelocity('Velocity = [0, 6.5, 30, 48, 80, 104, 111; 0, 0, 32, 48, 96, 120, 127]').curve;
const CURVES = { linear: C.CAL_PRESETS.linear, light: C.CAL_PRESETS.light, heavy: C.CAL_PRESETS.heavy,
  fixed: C.CAL_PRESETS.fixed, fp10: FP10, fit: FIT };
const play = (curve, v) => C.calVelocity(C.compileKeyboard({ velocity: curve }).cal, v);
const plays = (k, v) => C.calVelocity(k.cal, v);

/** every whole velocity 0..127 on a shaped curve: never quieter when harder, and the points rise / never fall */
function assertMonotone(curve, what) {
  assert.equal(C.checkCurve(curve, C.SHAPED_MAX_POINTS).ok, true, `${what}: a valid curve`);
  const c = { xs: curve.in, ys: curve.out, n: curve.in.length };
  let prev = -1;
  for (let v = 0; v <= 127; v += 0.25) {
    const y = C.calAt(c, v);
    assert.ok(y >= prev - 1e-9, `${what}: ${v} plays ${y} after ${prev}`);
    assert.ok(y >= 0 && y <= 127, `${what}: in range`);
    prev = y;
  }
}

test('shape sliders: unset = the saved curve itself (a TOUCH curve plays exactly as before)', () => {
  for (const [k, c] of Object.entries(CURVES)) {
    for (const adj of [undefined, null, {}, { heavier: 0, spread: 0, silentBelow: 0, loudest: 127 }, { junk: 3 }]) {
      assert.deepEqual(C.adjustCurve(c, adj), C.validCurve(c), `${k} ${JSON.stringify(adj)}`);
      const a = C.compileKeyboard({ velocity: c, adjust: adj }).cal;
      const b = C.compileCurve(c);
      for (let v = 1; v <= 127; v++) assert.equal(C.calVelocity(a, v), C.calVelocity(b, v), `${k} at ${v}`);
    }
  }
  assert.equal(C.normalizeAdjust({ heavier: 0, loudest: 127 }), null, 'defaults are stored as absent');
  assert.deepEqual(C.normalizeAdjust({ heavier: 40, spread: -7.6, silentBelow: '3', loudest: 0 }),
    { heavier: 25, spread: -8, loudest: 1 }, 'clamped, whole, non-numbers dropped');
  assert.deepEqual(C.normalizeAdjust(C.normalizeAdjust({ heavier: 12, silentBelow: 9 })),
    { heavier: 12, silentBelow: 9 }, 'idempotent');
});

test('shape sliders: what each one does (SL88 ±25 %, MainStage squeeze / spread, PianoTuner cut-off and cap)', () => {
  const lin = CURVES.linear;
  const at = (adj, v) => C.calVelocity(C.compileKeyboard({ velocity: lin, adjust: adj }).cal, v);
  assert.equal(at({ heavier: 25 }, 64), 48, 'Heavier 25 %: 64 plays 48');
  assert.equal(at({ heavier: -25 }, 64), 80, 'Lighter 25 %: 64 plays 80');
  for (const w of [-25, -10, 10, 25]) {
    assert.equal(at({ heavier: w }, 127), 127, `${w}: the hardest note still plays full`);
    assert.ok(at({ heavier: w }, 1) >= 1, `${w}: the softest note still sounds`);
  }
  assert.equal(at({ spread: -50 }, 1), 32, 'Squeeze 50 %: the softest note comes up to ≈ 32');
  assert.equal(at({ spread: -50 }, 127), 96, 'Squeeze 50 %: the hardest comes down to ≈ 96');
  assert.equal(at({ spread: -50 }, 64), 64, 'the middle stays');
  assert.equal(at({ spread: 50 }, 106), 127, 'Spread 50 %: full from ≈ 106');
  assert.equal(at({ spread: 50 }, 10), 1, 'Spread 50 %: soft notes go quiet but still sound');
  assert.equal(at({ silentBelow: 20 }, 19), 0, 'Silent below 20: 19 is silent');
  assert.equal(at({ silentBelow: 20 }, 20), 20, 'Silent below 20: 20 plays as before');
  assert.equal(at({ silentBelow: 20 }, 90), 90);
  assert.equal(at({ loudest: 100 }, 127), 100, 'Loudest 100: a cap');
  assert.equal(at({ loudest: 100 }, 99), 99, 'Loudest: below the cap unchanged');
  // on a curve with its own silent region (the FP-10 community curve: velocity 1 plays 0) a squeeze keeps it silent
  // and lifts the next key velocity at once (a point just after the curve leaves 0)
  const fp = (adj, v) => C.calVelocity(C.compileKeyboard({ velocity: FP10, adjust: adj }).cal, v);
  assert.equal(fp({ spread: -50 }, 1), 0, 'the curve’s own silence stays');
  assert.ok(fp({ spread: -50 }, 2) >= 32, `squeezed velocity 2 plays ${fp({ spread: -50 }, 2)}`);
  // on the assistant's curve (silence median 6.5)
  const ft = (adj, v) => C.calVelocity(C.compileKeyboard({ velocity: FIT, adjust: adj }).cal, v);
  assert.equal(ft({ spread: -40 }, 6), 0);
  assert.equal(ft({ spread: -40 }, 7), 26, '64 + (0.68 − 64) · 0.6');
});

test('shape sliders keep every curve monotone (exhaustive corners + 400 random settings on 6 curves)', () => {
  const rnd = mulberry32(48);
  const settings = [];
  for (const w of [-25, 0, 25]) {
    for (const s of [-50, 0, 50]) {
      for (const c of [0, 1, 30, 64]) {
        for (const m of [1, 64, 127]) settings.push({ heavier: w, spread: s, silentBelow: c, loudest: m });
      }
    }
  }
  for (let i = 0; i < 400; i++) {
    settings.push({ heavier: Math.round(rnd() * 50 - 25), spread: Math.round(rnd() * 100 - 50),
      silentBelow: rnd() < 0.5 ? 0 : Math.round(rnd() * 64),
      loudest: rnd() < 0.5 ? 127 : 1 + Math.round(rnd() * 126) });
  }
  for (const [k, c] of Object.entries(CURVES)) {
    for (const adj of settings) {
      const s = C.adjustCurve(c, adj);
      const what = `${k} ${JSON.stringify(adj)}`;
      assertMonotone(s, what);
      assert.ok(s.in.length <= C.SHAPED_MAX_POINTS, what);
      const kb = C.compileKeyboard({ velocity: c, adjust: adj });
      for (let v = 1; v <= 127; v++) {
        const base = play(c, v);
        const out = plays(kb, v);
        // silence only from the cut-off or the curve's own 0 (a sounding note never turns silent otherwise)
        if (base > 0 && v >= (adj.silentBelow || 0)) assert.ok(out >= 1, `${what}: ${v} sounded (${base}), now silent`);
        if (v < (adj.silentBelow || 0)) assert.equal(out, 0, `${what}: ${v} under the cut-off`);
        assert.ok(out <= (adj.loudest ?? 127), `${what}: cap`);
      }
    }
  }
});

test('simplified export: ≤ 12 points, monotone, close to the shaped curve; the text round-trips', () => {
  const rnd = mulberry32(7);
  let worst = 0;
  for (let i = 0; i < 200; i++) {
    const adj = { heavier: Math.round(rnd() * 50 - 25), spread: Math.round(rnd() * 100 - 50),
      silentBelow: Math.round(rnd() * 30), loudest: 90 + Math.round(rnd() * 37) };
    for (const c of Object.values(CURVES)) {
      const t = C.curveText({ velocity: c, adjust: adj });
      const p = C.parseVelocity(t.text);
      assert.equal(p.ok, true, t.text);
      assert.ok(p.curve.in.length <= C.CAL_MAX_POINTS);
      assertMonotone(p.curve, t.text);
      assert.equal(C.formatVelocity(p.curve), t.text, 'byte for byte');
      // the cut-off survives the simplification
      if (adj.silentBelow > 1) assert.equal(C.calVelocity(C.compileCurve(p.curve), adj.silentBelow - 1), 0, t.text);
      worst = Math.max(worst, t.error);
    }
  }
  assert.ok(worst < 3, `largest export error ${worst} velocity steps`);
  // a curve that already fits: unchanged, error 0
  assert.deepEqual(C.curveText({ velocity: FP10 }), { text: C.formatVelocity(FP10), error: 0 });
});

test('key balance: stored offsets, ±20, clamped to 1..127, never silent by itself; black keys', () => {
  assert.equal(C.normalizeBalance({}), null);
  assert.equal(C.normalizeBalance({ black: 0, keys: { 60: 0 } }), null);
  assert.deepEqual(C.normalizeBalance({ black: -33, keys: { 61: 4.4, 21: 99, x: 3, 128: 2, '060': 1, 40: '5' } }),
    { black: -20, keys: { 21: 20, 60: 1, 61: 4 } });
  const b = { black: 5, keys: { 60: -20, 61: 3, 100: 20 } };
  assert.deepEqual(C.normalizeBalance(C.normalizeBalance(b)), C.normalizeBalance(b), 'idempotent');
  const off = C.compileBalance(b);
  assert.equal(off[60], -20);
  assert.equal(off[61], 8, 'C#4: its own 3 + the black keys’ 5');
  assert.equal(off[62], 0);
  assert.equal(off[63], 5);
  assert.equal(C.balanceVelocity(off, 60, 10), 1, 'never below 1: the note still sounds');
  assert.equal(C.balanceVelocity(off, 60, 1), 1);
  assert.equal(C.balanceVelocity(off, 100, 120), 127, 'never above 127');
  assert.equal(C.balanceVelocity(off, 62, 64), 64);
  assert.equal(C.balanceVelocity(null, 60, 33), 33);
  for (let v = 1; v <= 127; v++) for (let n = 0; n < 128; n++) {
    const r = C.balanceVelocity(off, n, v);
    assert.ok(r >= 1 && r <= 127 && Number.isInteger(r));
  }
  assert.deepEqual([21, 22, 23, 24, 25, 108].map(C.isBlackKey), [false, true, false, false, true, false]);
  // with a curve: balance first, then the curve (a cut-off still silences a balanced-down note)
  const k = C.compileKeyboard({ velocity: C.CAL_PRESETS.linear, adjust: { silentBelow: 10 },
    balance: { keys: { 60: -5 } } });
  assert.equal(C.calVelocity(k.cal, C.balanceVelocity(k.bal, 60, 12)), 0, '12 − 5 = 7 is under the cut-off');
  assert.equal(C.calVelocity(k.cal, C.balanceVelocity(k.bal, 61, 12)), 12);
});

test('Even out on synthetic uneven boards: offsets toward the median, clipped at ±20, needs 8 keys', () => {
  const rnd = mulberry32(88);
  // a board whose keys are off by a known amount (one stuck hot key, a soft octave, black keys 6 hotter)
  const err = {};
  for (let n = 21; n <= 108; n++) {
    err[n] = (n >= 36 && n < 48 ? -9 : 0) + (C.isBlackKey(n) ? 6 : 0) + (n === 70 ? 30 : 0) + Math.round(rnd() * 2 - 1);
  }
  const hits = {};
  for (let n = 21; n <= 108; n++) hits[n] = [64 + err[n]];
  const r = C.evenOut(hits);
  assert.equal(r.ok, true);
  assert.equal(r.played, 88);
  assert.ok(Math.abs(r.median - 64) <= 1, `median ${r.median}`);
  for (let n = 21; n <= 108; n++) {
    const want = Math.max(-20, Math.min(20, Math.round(r.median - (64 + err[n]))));
    assert.equal(r.keys[n] ?? 0, want, `key ${n}`);
  }
  assert.deepEqual(r.clipped, [70], 'the stuck key needs more than 20');
  // after the offsets, every key but the clipped one plays within 1 of the median
  const off = C.compileBalance({ keys: r.keys });
  for (let n = 21; n <= 108; n++) {
    if (n === 70) continue;
    assert.ok(Math.abs(C.balanceVelocity(off, n, 64 + err[n]) - r.median) <= 1, `key ${n}`);
  }
  // the black-key offset in force is taken off the suggestion (the keys' own part)
  const r2 = C.evenOut(hits, { black: -6 });
  const off2 = C.compileBalance({ black: -6, keys: r2.keys });
  for (let n = 21; n <= 108; n++) {
    if (n === 70) continue;
    assert.ok(Math.abs(C.balanceVelocity(off2, n, 64 + err[n]) - r2.median) <= 1, `key ${n} with black −6`);
  }
  // a key played three times: its median counts
  const few = { 60: [50, 90, 52], 61: [60], 62: [60], 63: [60], 64: [60], 65: [60], 66: [60], 67: [60] };
  const r3 = C.evenOut(few);
  assert.equal(r3.keys[60], 8, '60 at median 52 → +8');
  // an even board: nothing to change
  const even = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [40 + i, [70]]));
  assert.deepEqual(C.evenOut(even).keys, {});
  // too few keys, junk ignored
  assert.deepEqual(C.evenOut({ 60: [64], 61: [70], 62: [0, 200], x: [5] }), { ok: false, reason: 'few', played: 2 });
  assert.equal(C.evenOut(new Map(Object.entries(hits).map(([n, v]) => [Number(n), v]))).ok, true, 'a Map works');
});

test('Fixed and the compiled keyboard', () => {
  assert.deepEqual([1, 100, 127, 0, 128, 64.5, '9', null].map(C.validFixed),
    [1, 100, 127, null, null, null, null, null]);
  assert.equal(C.compileKeyboard({}), null);
  assert.equal(C.compileKeyboard({ remember: true, touch: { shape: 2 } }), null, 'touch stays the controller’s');
  const k = C.compileKeyboard({ fixed: 77, velocity: FP10, balance: { black: 3 } });
  assert.equal(k.fixed, 77);
  assert.ok(k.cal && k.bal, 'the curve and the balance stay underneath (Fixed off brings them back)');
  assert.deepEqual([...[0, 64, 127].map((v) => C.calAt(C.keyboardCurve({ fixed: 77 }), v))], [77, 77, 77]);
  assert.equal(C.keyboardCurve({}), null);
  assert.equal(C.keyboardCurve({ velocity: FP10, adjust: { loudest: 90 } }).ys.at(-1), 90);
});

test('curve library: names, valid curves, unique, capped, idempotent; export text', () => {
  const raw = [
    { name: '  FP-10   light ', velocity: FP10, adjust: { heavier: -10, loudest: 127 } },
    { name: 'fp-10 LIGHT', velocity: C.CAL_PRESETS.linear }, // same name, case ignored: the first wins
    { name: '', velocity: FP10 },
    { name: 'x'.repeat(41), velocity: FP10 },
    { name: 'bad', velocity: { in: [0, 50, 40], out: [0, 1, 2] } },
    { name: 'Flat', velocity: { in: [0, 127], out: [90, 90] }, junk: 1 },
    'nope',
  ];
  const lib = C.normalizeLibrary(raw);
  assert.deepEqual(lib, [
    { name: 'FP-10 light', velocity: FP10, adjust: { heavier: -10 } },
    { name: 'Flat', velocity: { in: [0, 127], out: [90, 90] } },
  ]);
  assert.deepEqual(C.normalizeLibrary(lib), lib, 'idempotent');
  assert.deepEqual(C.normalizeLibrary('x'), []);
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, velocity: FP10 }));
  assert.equal(C.normalizeLibrary(many).length, C.LIBRARY_MAX);
  assert.equal(C.curveText(lib[1]).text, 'Velocity = [0, 127; 90, 90]');
  const t = C.curveText(lib[0]);
  assert.ok(C.parseVelocity(t.text).ok);
  assert.equal(C.curveText({ velocity: 'junk' }), null);
});

test('calAt on a shaped curve (> 12 points, searched by halving) = the linear walk, at every 0.01 step', () => {
  const walk = (c, v) => {
    if (v <= c.xs[0]) return c.ys[0];
    if (v >= c.xs[c.n - 1]) return c.ys[c.n - 1];
    let i = 1;
    while (c.xs[i] < v) i++;
    return c.ys[i - 1] + ((c.ys[i] - c.ys[i - 1]) * (v - c.xs[i - 1])) / (c.xs[i] - c.xs[i - 1]);
  };
  for (const c of Object.values(CURVES)) {
    const adjust = { heavier: 17, spread: -20, silentBelow: 9, loudest: 115 };
    const k = C.compileKeyboard({ velocity: c, adjust }).cal;
    assert.ok(k.n > C.CAL_MAX_POINTS);
    for (let v = -1; v <= 128; v += 0.01) assert.equal(C.calAt(k, v), walk(k, v), `${v}`);
  }
});

test('touch2-skeptic F1: the export keeps exactly the silent key velocities (12-point curves under every slider)', () => {
  // before the fix the simplification could drop the last silent point (a 1-step "error"), so keys under a cut-off
  // played 1 in the exported text: 27 of these 4000 cases (seed 7), and 0.2 % of a wider fuzz
  const rnd = mulberry32(7);
  const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  for (let t = 0; t < 1500; t++) {
    const n = ri(2, 12);
    const xs = new Set();
    while (xs.size < n) xs.add(ri(0, 127));
    const ins = [...xs].sort((a, b) => a - b);
    const outs = ins.map(() => ri(0, 127)).sort((a, b) => a - b);
    const base = C.checkCurve({ in: ins, out: outs }).curve;
    const adj = { heavier: ri(-25, 25), spread: ri(-50, 50), silentBelow: ri(0, 64), loudest: ri(1, 127) };
    const shaped = C.compileKeyboard({ velocity: base, adjust: adj }).cal;
    const t2 = C.curveText({ velocity: base, adjust: adj });
    const p = C.compileCurve(C.parseVelocity(t2.text).curve);
    for (let v = 1; v <= 127; v++) {
      const a = C.calVelocity(shaped, v);
      const b = C.calVelocity(p, v);
      assert.equal(a === 0, b === 0, `${JSON.stringify(adj)} ${t2.text}: ${v} plays ${a} in Rig, ${b} exported`);
    }
  }
  // a max below 3: the silent point stays (3 points) instead of an endless loop
  const r = C.simplifyCurve({ in: [0, 10, 11, 127], out: [0, 0, 5, 127] }, 2);
  assert.equal(r.curve.in.length, 3);
});
