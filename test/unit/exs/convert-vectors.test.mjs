// N6a: tools/exs/convert-vectors.json (the converter maths for the native converter's self-test, lane N6b) against
//   1. the reference maths, tools/exs/convert-ref.mjs (every checkpoint within 1e-9; frame counts, cut map, gain,
//      fade frames and HPF coefficients exactly or to 1e-12),
//   2. the job the importer itself plans (mapping.mjs planSegments), for the vectors that carry a `plan`,
//   3. ffmpeg, the 1.x converter (convert.mjs convertWithFfmpeg to 16-bit WAV at the source rate): every output frame
//      within tolerances.ffmpegLsb, cut-only vectors bit-exact, and the high-pass vectors again with ffmpeg's biquad
//      at precision=f64 within 1 LSB (its default precision drifts; skipped without ffmpeg),
//   4. the afconvert path's JS slicer (wav.mjs sliceWavSegments) on the cut + gain vectors, within 1 LSB.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderJob, signal, toFloat, highpassCoeffs, fadeFrames, gainFactor } from '../../../tools/exs/convert-ref.mjs';
import { planSegments, zoneSlice } from '../../../tools/exs/mapping.mjs';
import { buildWav, readWavInfo, sliceWavSegments } from '../../../tools/exs/wav.mjs';
import { convertWithFfmpeg, hasFfmpeg } from '../../../tools/exs/convert.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.resolve(here, '../../../tools/exs/convert-vectors.json');
const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const ff = hasFfmpeg() ? false : 'ffmpeg not installed';
let T;

before(() => {
  T = fs.mkdtempSync(path.join(os.tmpdir(), 'exs-vectors-'));
});
after(() => fs.rmSync(T, { recursive: true, force: true }));

/** The vector's source as a 16-bit interleaved WAV. */
function sourceWav(v) {
  const chs = signal(v.signal);
  const n = v.signal.frames;
  const c = v.signal.channels;
  const d = Buffer.alloc(n * c * 2);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) d.writeInt16LE(chs[k][i], (i * c + k) * 2);
  return buildWav({ channels: c, sampleRate: v.rate, bitsPerSample: 16 }, d);
}

/** Planar int16 of a 16-bit WAV. */
function readPcm(buf) {
  const info = readWavInfo(buf);
  const n = info.dataLength / info.blockAlign;
  const out = Array.from({ length: info.channels }, () => new Int16Array(n));
  for (let i = 0; i < n; i++) for (let k = 0; k < info.channels; k++) out[k][i] = buf.readInt16LE(info.dataOffset + i * info.blockAlign + k * 2);
  return out;
}

test('the file is small, versioned and covers cuts, gain, fade and the high-pass', () => {
  assert.ok(fs.statSync(FILE).size < 256 * 1024, 'well under 1 MB');
  assert.equal(doc.version, 1);
  const ids = doc.vectors.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  assert.ok(doc.vectors.some((v) => v.expect.cuts.length > 1 && v.job.highpassHz), 'HPF across a segment join');
  assert.ok(doc.vectors.some((v) => v.expect.fade && v.job.highpassHz && v.expect.gain !== 1), 'everything at once');
});

test('the reference maths reproduces every vector', () => {
  for (const v of doc.vectors) {
    const y = renderJob(toFloat(signal(v.signal)), { rate: v.rate, ...v.job });
    const e = v.expect;
    assert.equal(y[0].length, e.frames, `${v.id}: frames`);
    assert.equal(e.cuts.reduce((s, c) => s + c[2], 0), e.frames, `${v.id}: cut map covers the output`);
    assert.equal(gainFactor(v.job.gainDb), e.gain, `${v.id}: gain`);
    assert.deepEqual(fadeFrames(v.job.totalSec, v.job.fadeOutSec, v.rate), e.fade, `${v.id}: fade frames`);
    if (e.highpass) {
      const h = highpassCoeffs(v.job.highpassHz, v.rate);
      for (const k of Object.keys(h)) assert.ok(Math.abs(h[k] - e.highpass[k]) < 1e-12, `${v.id}: ${k}`);
    } else assert.equal(v.job.highpassHz, 0);
    for (const [f, vals] of e.checks) {
      vals.forEach((want, c) => assert.ok(Math.abs(y[c][f] - want) < 1e-9, `${v.id}: frame ${f} ch ${c}: ${y[c][f]} vs ${want}`));
    }
    y.forEach((ch, c) => {
      const rms = Math.sqrt(ch.reduce((s, q) => s + q * q, 0) / ch.length);
      assert.ok(Math.abs(rms - e.rms[c]) < 1e-9, `${v.id}: rms ch ${c}`);
    });
    // cut-only vectors on the frame-index signal: output frame k IS source frame src(k)
    if (v.signal.kind === 'index' && e.gain === 1 && !e.fade && !e.highpass) {
      const x = toFloat(signal(v.signal));
      for (const [o, s, len] of e.cuts) for (let i = 0; i < len; i++) assert.equal(y[0][o + i], x[0][s + i]);
    }
  }
});

test('vectors with a plan are the jobs the importer makes for those zones (planSegments + truncation fade)', () => {
  const planned = doc.vectors.filter((v) => v.plan);
  assert.ok(planned.length >= 2);
  for (const v of planned) {
    const { zone, sampleLength, maxSeconds } = v.plan;
    const seg = planSegments(zoneSlice(zone, { length: sampleLength }), sampleLength, maxSeconds ? Math.round(maxSeconds * v.rate) : 0);
    assert.deepEqual(v.job.segments, seg.segments, v.id);
    assert.equal(v.job.fadeOutSec, seg.truncated ? 0.25 : 0, v.id);
    assert.equal(v.job.totalSec, seg.frames / v.rate, v.id);
  }
});

test('ffmpeg (the 1.x converter) reproduces every vector within the stated 16-bit tolerance', ff, async () => {
  const worst = {};
  for (const v of doc.vectors) {
    const src = path.join(T, `${v.id}.wav`);
    fs.writeFileSync(src, sourceWav(v));
    const dst = path.join(T, `${v.id}.out.wav`);
    const r = await convertWithFfmpeg(src, dst, { format: 'wav', ...v.job });
    assert.ok(r.ok, `${v.id}: ${r.msg}`);
    const got = readPcm(fs.readFileSync(dst));
    const e = v.expect;
    assert.equal(got[0].length, e.frames, `${v.id}: frame count`);
    const y = renderJob(toFloat(signal(v.signal)), { rate: v.rate, ...v.job });
    const tol = v.job.highpassHz ? doc.tolerances.ffmpegLsb.highpass : doc.tolerances.ffmpegLsb.plain;
    let max = 0;
    for (let c = 0; c < got.length; c++) for (let i = 0; i < e.frames; i++) max = Math.max(max, Math.abs(got[c][i] - y[c][i] * 32768));
    worst[v.id] = Number(max.toFixed(2));
    assert.ok(max <= tol, `${v.id}: ffmpeg is ${max.toFixed(2)} LSB from the vector (tolerance ${tol})`);
    if (v.signal.kind === 'index' && e.gain === 1) assert.equal(max, 0, `${v.id}: cuts are bit-exact`);
    if (!v.job.highpassHz) continue;
    // the same chain with ffmpeg's biquad in double precision: the reference IS ffmpeg's filter, to rounding
    const dst64 = path.join(T, `${v.id}.f64.wav`);
    assert.ok((await convertWithFfmpeg(src, dst64, { format: 'wav', ...v.job, highpassHz: `${v.job.highpassHz}:precision=f64` })).ok);
    const g64 = readPcm(fs.readFileSync(dst64));
    let m64 = 0;
    for (let c = 0; c < g64.length; c++) for (let i = 0; i < e.frames; i++) m64 = Math.max(m64, Math.abs(g64[c][i] - y[c][i] * 32768));
    worst[`${v.id} f64`] = Number(m64.toFixed(2));
    assert.ok(m64 <= doc.tolerances.ffmpegLsb.highpassF64, `${v.id}: ffmpeg f64 high-pass is ${m64.toFixed(2)} LSB off`);
  }
  console.log('ffmpeg worst |error| in LSB per vector:', JSON.stringify(worst));
});

test('the afconvert path (wav.mjs sliceWavSegments) reproduces the cut + gain vectors within 1 LSB', () => {
  const plain = doc.vectors.filter((v) => v.expect.afconvert);
  assert.ok(plain.length >= 6);
  for (const v of plain) {
    const gain = Math.abs(v.job.gainDb) >= 0.05 ? v.job.gainDb : 0; // convertWithAfconvert's threshold
    const segs = v.job.segments.length ? v.job.segments : [{ start: 0, end: null }];
    const got = readPcm(sliceWavSegments(sourceWav(v), segs, gain));
    assert.equal(got[0].length, v.expect.frames, v.id);
    for (const [f, vals] of v.expect.checks) {
      vals.forEach((want, c) => assert.ok(Math.abs(got[c][f] - want * 32768) <= doc.tolerances.afconvertLsb, `${v.id}: frame ${f}`));
    }
  }
});
