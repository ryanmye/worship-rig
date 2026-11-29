// Reference maths of one importer conversion job (N6a), the executable spec behind tools/exs/convert-vectors.json:
// what convert.mjs's ffmpeg chain (ffmpegArgs) does to the source samples BEFORE resampling and encoding, in float64.
// The native converter (NATIVE-GAPS N6 step 3, Swift) reproduces this and replays the vectors in its self-test; the
// node test test/unit/exs/convert-vectors.test.mjs checks this file, ffmpeg itself and wav.mjs's afconvert-path
// slicer against the same vectors. Pure (no node:*).
//
// The chain, in order (ffmpegArgs: atrim → asetpts → highpass per segment, concat, volume, afade):
//   1. cut: each segment [start, end) in source frames (end null = to the end), clamped to the file, in play order;
//   2. high-pass (when highpassHz > 0): ffmpeg's `highpass=f=<hz>` = RBJ 2-pole high-pass, Q 0.707 (ffmpeg's default
//      width), direct form I, state reset to 0 at the START OF EVERY SEGMENT (one filter instance per segment);
//   3. join the segments;
//   4. gain (when |gainDb| >= 0.05): × 10^(round2(gainDb) / 20), round2 = the 2-decimal value ffmpegArgs prints;
//   5. fade-out (when fadeOutSec > 0 and totalSec > fadeOutSec): ffmpeg afade t=out, curve tri (linear):
//      start = round(us(round6(totalSec - fadeOutSec)) × rate / 1e6), n = round(us(fadeOutSec) × rate / 1e6),
//      frame t × clamp((start + n - t) / n, 0, 1) (so the frame at start + n and after is 0).
// afconvert path (no ffmpeg): steps 1, 3 and 4 only (wav.mjs sliceWavSegments: integer PCM, rounded); no HPF, no fade.

/** The importer's high-pass: 10 Hz (core.mjs HPF_HZ), Q as ffmpeg's `highpass` default width. */
export const HPF_Q = 0.707;

/**
 * RBJ high-pass biquad coefficients normalized by a0: y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2.
 * @param {number} hz @param {number} rate @param {number} [q]
 */
export function highpassCoeffs(hz, rate, q = HPF_Q) {
  const w0 = (2 * Math.PI * hz) / rate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0, b1: -(1 + cos) / a0, b2: (1 + cos) / 2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0,
  };
}

/** Fade-out frame numbers exactly as ffmpeg derives them from afade's st / d (microsecond durations). */
export function fadeFrames(totalSec, fadeOutSec, rate) {
  if (!(fadeOutSec > 0 && totalSec > fadeOutSec)) return null;
  const stUs = Math.round(Number((totalSec - fadeOutSec).toFixed(6)) * 1e6);
  const dUs = Math.round(fadeOutSec * 1e6);
  return { start: Math.round((stUs * rate) / 1e6), frames: Math.round((dUs * rate) / 1e6) };
}

/** The gain factor applied, or 1 (below ffmpegArgs' 0.05 dB threshold). */
export function gainFactor(gainDb) {
  return gainDb && Math.abs(gainDb) >= 0.05 ? 10 ** (Number(gainDb.toFixed(2)) / 20) : 1;
}

/**
 * Render a job over planar float input.
 * @param {Float64Array[]|Float32Array[]} input  one array per channel, all the same length (source frames)
 * @param {{ rate:number, segments?:{start:number,end:number|null}[], gainDb?:number, fadeOutSec?:number,
 *   totalSec?:number, highpassHz?:number }} job
 * @returns {Float64Array[]} one array per channel
 */
export function renderJob(input, job) {
  const n = input[0].length;
  const segs = (job.segments && job.segments.length ? job.segments : [{ start: 0, end: null }]).map((s) => {
    const a = Math.max(0, Math.min(n, Math.round(s.start || 0)));
    const b = s.end == null ? n : Math.max(a, Math.min(n, Math.round(s.end)));
    return [a, b];
  });
  const total = segs.reduce((t, [a, b]) => t + b - a, 0);
  const hp = job.highpassHz ? highpassCoeffs(job.highpassHz, job.rate) : null;
  const g = gainFactor(job.gainDb || 0);
  const fade = fadeFrames(job.totalSec || 0, job.fadeOutSec || 0, job.rate);
  return input.map((x) => {
    const y = new Float64Array(total);
    let k = 0;
    for (const [a, b] of segs) {
      let x1 = 0;
      let x2 = 0;
      let y1 = 0;
      let y2 = 0;
      for (let i = a; i < b; i++) {
        let v = x[i];
        if (hp) {
          const o = hp.b0 * v + hp.b1 * x1 + hp.b2 * x2 - hp.a1 * y1 - hp.a2 * y2;
          x2 = x1;
          x1 = v;
          y2 = y1;
          y1 = o;
          v = o;
        }
        y[k++] = v;
      }
    }
    for (let t = 0; t < total; t++) {
      let v = y[t] * g;
      if (fade) v *= Math.max(0, Math.min(1, (fade.start + fade.frames - t) / fade.frames));
      y[t] = v;
    }
    return y;
  });
}

// ---------------------------------------------------------------- test signals (integer-only, so every language
// generates the same int16 frames; float sample = int16 / 32768)

/**
 * @param {{ kind:'index'|'noise', frames:number, channels:number, seed?:number, amp?:number, dc?:number[] }} sig
 *   index: ch0 = i & 0x7fff, ch1 = i >> 15 (convert.test.mjs's frame-index signal; frame i is unique for i < 2^30);
 *   noise: xorshift32 from `seed` (x ^= x<<13; x ^= x>>>17; x ^= x<<5, unsigned), one step per sample, frame-major
 *     (ch0 then ch1), sample = trunc(((x >>> 16) - 32768) × amp / 32768) + dc[c], clamped to int16
 * @returns {Int16Array[]} one array per channel
 */
export function signal(sig) {
  const out = Array.from({ length: sig.channels }, () => new Int16Array(sig.frames));
  if (sig.kind === 'index') {
    for (let i = 0; i < sig.frames; i++) {
      out[0][i] = i & 0x7fff;
      if (sig.channels > 1) out[1][i] = i >> 15;
    }
    return out;
  }
  let x = sig.seed >>> 0 || 1;
  for (let i = 0; i < sig.frames; i++) {
    for (let c = 0; c < sig.channels; c++) {
      x ^= x << 13;
      x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      const v = Math.trunc((((x >>> 16) - 32768) * sig.amp) / 32768) + (sig.dc?.[c] || 0);
      out[c][i] = Math.max(-32768, Math.min(32767, v));
    }
  }
  return out;
}

/** int16 planar → float64 planar (÷ 32768, as AVAudioFile / ffmpeg decode 16-bit PCM). */
export const toFloat = (chs) => chs.map((c) => Float64Array.from(c, (v) => v / 32768));
