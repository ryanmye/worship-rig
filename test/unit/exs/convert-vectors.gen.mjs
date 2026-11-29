// N6a: (re)write tools/exs/convert-vectors.json, the converter maths as replayable vectors for the native
// converter's self-test (lane N6b): `node test/unit/exs/convert-vectors.gen.mjs`. The expected values come from
// tools/exs/convert-ref.mjs; convert-vectors.test.mjs checks them against that file, against ffmpeg (the 1.x
// converter) and against wav.mjs's afconvert-path slicer. Format: docs/garageband-import.md "Converter test vectors".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderJob, signal, toFloat, highpassCoeffs, fadeFrames, gainFactor, HPF_Q } from '../../../tools/exs/convert-ref.mjs';
import { planSegments, zoneSlice } from '../../../tools/exs/mapping.mjs';
import { HPF_HZ } from '../../../tools/exs/core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.resolve(here, '../../../tools/exs/convert-vectors.json');

const IDX = (frames) => ({ kind: 'index', frames, channels: 2 });
const NOISE = (frames, seed, dc = [1500, -900]) => ({ kind: 'noise', frames, channels: 2, seed, amp: 8000, dc });

/** A job the importer would make for a zone (core.mjs planJobs: planSegments + the truncation fade). */
function fromZone(zone, length, rate, maxSec, extra = {}) {
  const seg = planSegments(zoneSlice(zone, { length }), length, maxSec ? Math.round(maxSec * rate) : 0);
  return {
    plan: { zone, sampleLength: length, maxSeconds: maxSec },
    job: {
      segments: seg.segments, fadeOutSec: seg.truncated ? 0.25 : 0, totalSec: seg.frames != null ? seg.frames / rate : 0,
      ...extra,
    },
  };
}

const V = [
  { id: 'cut-one', note: 'one slice [12345, 23456): sample-exact, no other processing', rate: 44100, signal: IDX(200000),
    job: { segments: [{ start: 12345, end: 23456 }] } },
  { id: 'cut-open-end', note: 'end null = to the end of the file', rate: 44100, signal: IDX(200000),
    job: { segments: [{ start: 150000, end: null }] } },
  { id: 'cut-two-segments', note: 'attack then its tail after padding (Steinway "Zone #1"), joined', rate: 44100,
    signal: IDX(200000), job: { segments: [{ start: 100000, end: 104410 }, { start: 105000, end: 180000 }] } },
  { id: 'cut-tail-before', note: 'louder layer: own attack, shared tail EARLIER in the file', rate: 44100,
    signal: IDX(200000), job: { segments: [{ start: 190000, end: 195000 }, { start: 50000, end: 60000 }] } },
  { id: 'cut-clamped', note: 'an end past the file stops at the file end', rate: 44100, signal: IDX(50000),
    job: { segments: [{ start: 40000, end: 60000 }] } },
  { id: 'gain', note: 'gain -3.4 dB, one slice', rate: 44100, signal: NOISE(30000, 7),
    job: { segments: [{ start: 1000, end: 25000 }], gainDb: -3.4 } },
  { id: 'gain-below-threshold', note: '|gainDb| < 0.05: no gain at all', rate: 44100, signal: NOISE(8000, 8),
    job: { segments: [{ start: 0, end: 8000 }], gainDb: -0.04 } },
  { id: 'gain-at-threshold', note: '|gainDb| = 0.05: applied (round2 = -0.05)', rate: 44100, signal: NOISE(8000, 9),
    job: { segments: [{ start: 10, end: 7000 }], gainDb: -0.05 } },
  { id: 'hpf-whole', note: '10 Hz high-pass over the whole file (no cut): removes the DC', rate: 44100,
    signal: NOISE(60000, 12345), job: { highpassHz: HPF_HZ } },
  { id: 'hpf-48k', note: 'the same filter at 48 kHz (coefficients depend on the source rate)', rate: 48000,
    signal: NOISE(48000, 4242), job: { segments: [{ start: 500, end: 40000 }], highpassHz: HPF_HZ } },
  { id: 'hpf-two-segments', note: 'one filter per segment: state resets to 0 at the second segment', rate: 44100,
    signal: NOISE(60000, 31337), job: { segments: [{ start: 1000, end: 20000 }, { start: 40000, end: null }], highpassHz: HPF_HZ } },
  { id: 'fade', note: 'fade-out of the last 0.25 s, linear, ffmpeg afade frame maths', rate: 44100,
    signal: NOISE(30000, 99), job: { segments: [{ start: 0, end: 22050 }], fadeOutSec: 0.25, totalSec: 22050 / 44100 } },
  { id: 'fade-48k-odd', note: 'fade at 48 kHz with a total that is not a whole number of microseconds', rate: 48000,
    signal: NOISE(40000, 5), job: { segments: [{ start: 3, end: 30004 }], fadeOutSec: 0.25, totalSec: 30001 / 48000 } },
  { id: 'importer-truncated', note: 'a two-segment zone cut by max-seconds (planSegments): HPF + gain + fade', rate: 44100,
    signal: NOISE(200000, 2026), ...fromZone({ sampleStart: 100000, sampleEnd: 104410, segment2: { start: 105000, end: 180000 } }, 200000, 44100, 1, { gainDb: -4.2, highpassHz: HPF_HZ }) },
  { id: 'importer-auto-48k', note: 'one zone, 48 kHz source, auto cap 11 s not reached: HPF + headroom gain only', rate: 48000,
    signal: NOISE(96000, 77), ...fromZone({ sampleStart: 2000, sampleEnd: 90000 }, 96000, 48000, 11, { gainDb: -1, highpassHz: HPF_HZ }) },
];

/** Checkpoint frames: the ends, every segment join and the fade edges (±3), plus 48 spread through the output. */
function checkFrames(total, joins, fade) {
  const s = new Set();
  const add = (k) => k >= 0 && k < total && s.add(k);
  for (let k = 0; k < 8; k++) {
    add(k);
    add(total - 1 - k);
  }
  for (const j of [...joins, ...(fade ? [fade.start, fade.start + fade.frames] : [])]) for (let d = -3; d <= 3; d++) add(j + d);
  for (let k = 0; k < 48; k++) add(Math.floor(((k + 0.5) * total) / 48));
  return [...s].sort((a, b) => a - b);
}

const r9 = (v) => Number(v.toFixed(9));

const vectors = V.map((v) => {
  const x = toFloat(signal(v.signal));
  const y = renderJob(x, { rate: v.rate, ...v.job });
  const n = v.signal.frames;
  const segs = (v.job.segments?.length ? v.job.segments : [{ start: 0, end: null }]).map((sg) => {
    const a = Math.max(0, Math.min(n, sg.start));
    return [a, sg.end == null ? n : Math.max(a, Math.min(n, sg.end))];
  });
  const cuts = [];
  let k = 0;
  for (const [a, b] of segs) {
    cuts.push([k, a, b - a]);
    k += b - a;
  }
  const fade = fadeFrames(v.job.totalSec || 0, v.job.fadeOutSec || 0, v.rate);
  const frames = checkFrames(y[0].length, cuts.slice(1).map((c) => c[0]), fade);
  const rms = y.map((c) => r9(Math.sqrt(c.reduce((s, q) => s + q * q, 0) / c.length)));
  const plain = !v.job.highpassHz && !fade; // what the afconvert path also does (cut + gain only)
  return {
    id: v.id,
    note: v.note,
    rate: v.rate,
    signal: v.signal,
    ...(v.plan ? { plan: v.plan } : {}),
    job: { segments: v.job.segments || [], gainDb: v.job.gainDb || 0, fadeOutSec: v.job.fadeOutSec || 0, totalSec: v.job.totalSec || 0, highpassHz: v.job.highpassHz || 0 },
    expect: {
      frames: y[0].length,
      cuts,
      gain: gainFactor(v.job.gainDb || 0),
      fade,
      highpass: v.job.highpassHz ? highpassCoeffs(v.job.highpassHz, v.rate) : null,
      checks: frames.map((f) => [f, y.map((c) => r9(c[f]))]),
      rms,
      afconvert: plain,
    },
  };
});

const doc = {
  format: 'worship-rig exs converter vectors',
  version: 1,
  spec: 'tools/exs/convert-ref.mjs; docs/garageband-import.md "Converter test vectors"',
  highpass: { hz: HPF_HZ, q: HPF_Q, form: 'RBJ 2-pole high-pass, direct form I, double precision, state reset per segment' },
  tolerances: {
    native: 1e-5,
    ffmpegLsb: { plain: 1, highpass: 64, highpassF64: 1 },
    afconvertLsb: 1,
    note: 'native: |value - expected| on float samples (x / 32768) before resampling and encoding, with the biquad in double precision (a float32 biquad drifts ~5e-4 at 10 Hz). ffmpeg (16-bit WAV out): plain cuts / gain / fade within rounding; its default high-pass runs on 16-bit or float32 samples and drifts up to ~30 LSB from the exact maths (measured on 6.1), with precision=f64 it is within 1 LSB.',
  },
  vectors,
};
fs.writeFileSync(FILE, JSON.stringify(doc, null, 1) + '\n');
console.log(`wrote ${FILE}: ${vectors.length} vectors, ${fs.statSync(FILE).size} bytes`);
