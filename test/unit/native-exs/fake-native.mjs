// Lane N6b test helpers: what the Swift side of the native importer does, in Node.
//   fakeConvert(job, ctx, o)   RigAudioConvert's contract over node:fs: decode the source WAV (the synthetic
//                              library's files are WAVs, also when named .caf), render the job with
//                              convert-ref.mjs (the maths the Swift converter must match: cut, 10 Hz HPF per
//                              segment, gain, fade), write 16-bit PCM WAV bytes to `<dst>.part`, rename. A stand-in
//                              for AAC: the core only sees the file names, and the tests can read the cuts back
//                              exactly. ctx.signal aborts at once.
//   nativeNodeAdapter(o)       tools/exs/node-adapter.mjs as an ASYNC adapter that reports only the `native`
//                              encoder and converts with fakeConvert (the port tests in Node)
//   fakeSwiftBridge(scope, o)  the `rigExs` primitives over fsPrimitives (scope-mirror.mjs) + fakeConvert, answering
//                              {v} / {e, msg} as RigImporterPage does: the Chromium tests' Swift
import fs from 'node:fs';
import { readWavInfo, buildWav } from '../../../tools/exs/wav.mjs';
import { renderJob } from '../../../tools/exs/convert-ref.mjs';
import { nodeAdapter } from '../../../tools/exs/node-adapter.mjs';
import { fsPrimitives } from './scope-mirror.mjs';

/** Decode a 16-bit PCM WAV to planar floats. */
function decode(buf) {
  const info = readWavInfo(buf);
  const ch = info.channels;
  const n = Math.floor(info.dataLength / (2 * ch));
  const out = Array.from({ length: ch }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) out[c][i] = buf.readInt16LE(info.dataOffset + (i * ch + c) * 2) / 32768;
  }
  return { rate: info.sampleRate, chans: out };
}

/**
 * @param {object} job  the core's convert job
 * @param {{signal?: AbortSignal}} ctx
 * @param {{ms?: number, fail?: (job: object) => string|null, calls?: object[]}} [o]
 */
export async function fakeConvert(job, ctx, o = {}) {
  if (o.calls) o.calls.push({ src: job.src, dst: job.dst, segments: job.segments, gainDb: job.gainDb });
  const signal = ctx && ctx.signal;
  if (signal?.aborted) return { ok: false, msg: 'cancelled', cancelled: true };
  if (o.ms) {
    const stopped = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), o.ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        resolve(true);
      }, { once: true });
    });
    if (stopped) return { ok: false, msg: 'cancelled', cancelled: true };
  }
  const why = o.fail && o.fail(job);
  if (why) return { ok: false, msg: why };
  let src;
  try {
    src = decode(fs.readFileSync(job.src));
  } catch (e) {
    return { ok: false, msg: `cannot decode ${job.src}: ${e.message}` };
  }
  const y = renderJob(src.chans, { ...job, rate: src.rate });
  const n = y[0].length;
  const data = Buffer.alloc(n * y.length * 2);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < y.length; c++) {
      const v = Math.max(-32768, Math.min(32767, Math.round(y[c][i] * 32768)));
      data.writeInt16LE(v, (i * y.length + c) * 2);
    }
  }
  const part = `${job.dst}.part`;
  fs.writeFileSync(part, buildWav({ channels: y.length, sampleRate: src.rate, bitsPerSample: 16 }, data));
  fs.renameSync(part, job.dst);
  return { ok: true };
}

/**
 * The Node adapter, asynchronous, as the page sees Swift: only the native encoder.
 * @param {{env?: object, ms?: number, calls?: object[]}} [o]
 */
export function nativeNodeAdapter(o = {}) {
  const A = nodeAdapter(o.env || {});
  const wrap = {};
  for (const [k, v] of Object.entries(A)) {
    wrap[k] = typeof v === 'function' ? (...a) => Promise.resolve().then(() => v(...a)) : v;
  }
  wrap.env = A.env;
  wrap.sync = false;
  wrap.encoders = async () => ({ ffmpeg: false, afconvert: false, native: true, ffmpegPath: null });
  wrap.convert = (job, ctx) => fakeConvert(job, ctx, o);
  return wrap;
}

/**
 * The rigExs handler as RigImporterPage answers it, for a page under test.
 * @param {{readRoots:string[], home:string, cache:string, repoRoot?:string|null}} scope
 * @param {{config: object, ms?: number, calls?: object[], onProgress?: Function, onReady?: Function}} o
 * @returns {{handle(body: object): Promise<object>, P: object, writes: string[], jobs: Map<number, AbortController>}}
 */
export function fakeSwiftBridge(scope, o) {
  const P = fsPrimitives(scope);
  const writes = [];
  const jobs = new Map();
  const ok = (v) => ({ v: v === undefined ? null : v });
  const fail = (e) => ({ e: e.code || 'EIO', msg: e.message });
  const prim = {
    list: (b) => P.list(b.p),
    stat: (b) => P.stat(b.p),
    read: (b) => Buffer.from(P.read(b.p)).toString('base64'),
    realpath: (b) => P.realpath(b.p),
    mkdir: (b) => (writes.push(b.p), P.mkdir(b.p)),
    write: (b) => (writes.push(b.p), P.write(b.p, b.text !== undefined ? b.text : Buffer.from(b.b64, 'base64'))),
    rename: (b) => (writes.push(b.to), P.rename(b.p, b.to)),
    remove: (b) => (writes.push(b.p), P.remove(b.p)),
    link: (b) => (writes.push(b.to), P.link(b.p, b.to)),
    freeBytes: (b) => P.freeBytes(b.p),
    encoders: () => ({ ffmpeg: false, afconvert: false, native: true, ffmpegPath: null }),
  };
  return {
    P,
    writes,
    jobs,
    async handle(body) {
      const m = body && body.m;
      if (m === 'config') return ok(o.config);
      if (m === 'ready') return ok(o.onReady ? o.onReady() : true);
      if (m === 'log') return ok(true);
      if (m === 'progress') return ok(o.onProgress ? o.onProgress(JSON.parse(body.json)) : true);
      if (m === 'convertCancel') {
        jobs.get(body.id)?.abort();
        return ok(true);
      }
      if (m === 'convert') {
        try {
          P.checkConvert(body.job, body.tmpDir);
        } catch (e) {
          return fail(e);
        }
        writes.push(body.job.dst);
        const ac = new AbortController();
        jobs.set(body.id, ac);
        try {
          return ok(await fakeConvert(body.job, { signal: ac.signal }, o));
        } finally {
          jobs.delete(body.id);
        }
      }
      if (!prim[m]) return { e: 'ENOSYS', msg: `unknown primitive ${m}` };
      await new Promise((r) => setImmediate(r)); // Swift answers on a later turn
      try {
        return ok(prim[m](body));
      } catch (e) {
        return fail(e);
      }
    },
  };
}
