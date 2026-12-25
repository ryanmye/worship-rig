#!/usr/bin/env node
// KNOB (D109): how loud every sound is along the way of its one knob, through the real core (native/core/tools/rig_replay).
//   node tools/knob/levels.mjs --replay <rig_replay> --work <dir> [--only <id regex>] [--flat] [--samples <pack manifest.json>]
// Prints a line per sound (dB against the middle, BS.1770, at the five places) and, per kind, what LEVELS in
// app/js/shared/one-knob.js should be: with --flat (measured without LEVELS) the numbers to put in.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { knobKind, knobRows, withRows } from '../../app/js/shared/one-knob.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const REPLAY = arg('--replay');
const WORK = arg('--work');
const ONLY = new RegExp(arg('--only', '.'));
const SAMPLES = arg('--samples'); // a pack's own sounds instead of the app's
const FLAT = process.argv.includes('--flat');
const AT = [-1, -0.5, 0, 0.5, 1];
const FX = { reverb: { size: 0.62, damp: 0.5, predelay: 0.025, returnGain: 1 }, delay: { time: 0.42, feedback: 0.3,
  pingpong: false, tone: 0.4, sync: 'off', returnGain: 0.8 }, master: { volume: 0.35 } };
/** Two chords and a line for hands; the same an octave or two down for a bass, up for bells. [second, note, length, velocity] */
const PHRASE = [[0.2, 50], [0.2, 57], [0.2, 62], [0.2, 66], [1.2, 69], [1.7, 66], [2.2, 47], [2.2, 54], [2.2, 62], [2.2, 66],
  [3.2, 71], [3.7, 69]].map(([t, n]) => [t, n, n >= 69 ? 0.9 : 1.9, n >= 69 ? 82 : 74]);
const BASS = [[0.2, 38], [1.2, 38], [1.7, 45], [2.2, 35], [3.2, 42], [3.7, 47]].map(([t, n]) => [t, n, 0.9, 80]);

/** Loudness of a float stereo WAV (gated, BS.1770, 48 kHz). */
export function loudness(file) {
  const b = fs.readFileSync(file);
  let p = 12;
  while (b.toString('ascii', p, p + 4) !== 'data') p += 8 + b.readUInt32LE(p + 4);
  const a = new Float32Array(b.buffer.slice(b.byteOffset + p + 8, b.byteOffset + p + 8 + b.readUInt32LE(p + 4)));
  const n = a.length / 2;
  const e = new Float64Array(n);
  for (const c of [0, 1]) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, w1 = 0, w2 = 0;
    for (let i = 0; i < n; i++) {
      const x = a[2 * i + c];
      const y = 1.53512485958697 * x - 2.69169618940638 * x1 + 1.19839281085285 * x2 + 1.69065929318241 * y1
        - 0.73248077421585 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      const w = y - 2 * u1 + u2 + 1.99004745483398 * w1 - 0.99007225036621 * w2;
      u2 = u1; u1 = y; w2 = w1; w1 = w;
      e[i] += w * w;
    }
  }
  const z = [];
  for (let s = 0; s + 19200 <= n; s += 4800) {
    let m = 0;
    for (let i = s; i < s + 19200; i++) m += e[i];
    z.push(m / 19200);
  }
  const db = (v) => -0.691 + 10 * Math.log10(v + 1e-20);
  const mean = (v) => v.reduce((x, y) => x + y, 0) / Math.max(1, v.length);
  const loud = z.filter((v) => db(v) > -70);
  const gate = db(mean(loud)) - 10;
  return db(mean(loud.filter((v) => db(v) > gate)));
}

function measure(meta, k) {
  const base = { instrument: meta.ref, gain: 0.8, sends: { reverb: 0.25, delay: 0.05, chorus: 0 }, params: {}, bendEnabled: false };
  const rows = knobRows(base, meta, k);
  if (FLAT) rows.gain = base.gain;
  const slot = withRows(base, rows);
  const lines = [{ t: 0, m: { v: 1, op: 'prepare', id: 1, patch: { slots: [slot], fx: FX, modWheel: { target: 'none' },
    expression: { target: 'none' } } } }, { t: 0, m: { v: 1, op: 'commit', token: 1, when: 0 } }];
  for (const [t, n, d, vel] of knobKind(meta) === 'bass' ? BASS : PHRASE) {
    lines.push({ t, m: { v: 1, op: 'play', e: 'on', n, vel, when: t } }, { t: t + d, m: { v: 1, op: 'play', e: 'off', n, when: t + d } });
  }
  lines.sort((a, b) => a.t - b.t);
  const f = path.join(WORK, 'knob');
  fs.writeFileSync(`${f}.jsonl`, `${lines.map((x) => JSON.stringify(x)).join('\n')}\n`);
  execFileSync(REPLAY, ['--messages', `${f}.jsonl`, '--app', path.join(REPO, 'app'), '--seconds', '5', '--wav', `${f}.wav`,
    ...(SAMPLES ? ['--samples', SAMPLES] : [])],
    { stdio: 'ignore', timeout: 120000 });
  return loudness(`${f}.wav`);
}

/** A pack's sounds as listInstruments() has them. */
const packList = () => Object.values(JSON.parse(fs.readFileSync(SAMPLES, 'utf8')).instruments).map((x) => ({
  ref: { type: 'sampler', id: `user:${x.id}` }, name: x.name, group: x.group, category: x.category,
  params: [{ key: 'release', min: 0.02, max: 1.5, default: x.release ?? 0.12 }, { key: 'tone', min: 0, max: 1, default: 1 }] }));
const list = (SAMPLES ? packList() : JSON.parse(fs.readFileSync(path.join(REPO, 'native/contract/engine-api.json'), 'utf8')).instruments.list)
  .filter((m) => !m.hidden && ONLY.test(m.ref.id));
const by = {};
let worst = 0;
for (const meta of list) {
  const l = AT.map((k) => measure(meta, k));
  const rel = l.map((x) => x - l[2]);
  (by[knobKind(meta)] ||= []).push([meta, rel]);
  worst = Math.max(worst, ...rel.map(Math.abs));
  console.log(knobKind(meta).padEnd(8), meta.ref.id.padEnd(18), rel.map((x) => x.toFixed(1).padStart(6)).join(''));
}
console.log('most', worst.toFixed(2), 'dB');
if (FLAT) {
  const four = (f) => `[${[0, 1, 3, 4].map((c) => Math.round(f(c) * 10) / 10 || 0).join(', ')}]`;
  const ids = [];
  for (const [kind, rows] of Object.entries(by)) {
    const mid = (c) => {
      const v = rows.map(([, r]) => r[c]).sort((x, y) => x - y);
      return -v[Math.floor(v.length / 2)];
    };
    console.log(`  ${kind}: ${four(mid)},`);
    for (const [m, r] of rows) if ([0, 1, 3, 4].some((c) => Math.abs(r[c] + mid(c)) > 0.6)) ids.push(`  '${m.ref.id}': ${four((c) => -r[c])},`);
  }
  console.log(ids.join('\n'));
}
