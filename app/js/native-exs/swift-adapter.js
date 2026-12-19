// Lane N6b: the importer core's adapter (docs/garageband-import.md "Importer core (N6a)" → "The adapter") over the
// Swift primitives of the native Mac app (RigImporter.swift, RigImporterPage). Every member is one message to
// `webkit.messageHandlers.rigExs` (a WKScriptMessageHandlerWithReply), answered {v: value} or {e: code, msg}. Swift
// checks every path against its own scope (roots, home and cache from its configuration, never from this page);
// this file only carries the calls. Bytes travel as base64 (a reply holds property-list values only). Audio never
// comes here: `convert` hands Swift a job (RigAudioConvert reads the source and writes the file itself).
// Pure: no DOM; `call` is injected (exs-host.js: the message handler; the tests: a fake bridge).

/** @param {string} b64 @returns {Uint8Array} */
export function fromBase64(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** @param {Uint8Array} bytes @returns {string} */
export function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** A macrotask turn that no hidden-page timer throttling delays (MessageChannel, not setTimeout). */
export function macrotask() {
  if (typeof MessageChannel !== 'function') return new Promise((r) => setTimeout(r, 0));
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
}

/**
 * @param {(m: string, args?: object) => Promise<any>} call  one primitive; resolves the raw reply
 * @param {{home:string, pid:number, cpus:number, repoRoot:string|null}} env  from Swift's `config`
 * @returns {object} the adapter
 */
export function swiftAdapter(call, env) {
  /** The reply's value, or throw an Error with the Node code Swift gave (ESCOPE for the scope). */
  const run = (m, args) => Promise.resolve(call(m, args)).then((r) => {
    if (r && typeof r === 'object' && 'v' in r) return r.v;
    const e = new Error(`${m}: ${(r && (r.msg || r.e || r.error)) || 'no reply'}`);
    e.code = (r && r.e) || 'EIO';
    throw e;
  });
  let next = 1;
  return {
    env: { home: env.home, cwd: '/', pid: env.pid, cpus: env.cpus, repoRoot: env.repoRoot ?? null },
    list: (p) => run('list', { p }),
    stat: (p) => run('stat', { p }),
    read: (p) => run('read', { p }).then(fromBase64),
    realpath: (p) => run('realpath', { p }),
    mkdir: (p) => run('mkdir', { p }).then(() => undefined),
    write: (p, data) => run('write', typeof data === 'string' ? { p, text: data } : { p, b64: toBase64(data) })
      .then(() => undefined),
    rename: (a, b) => run('rename', { p: a, to: b }).then(() => undefined),
    remove: (p) => run('remove', { p }).then(() => undefined),
    link: (a, b) => run('link', { p: a, to: b }).then(() => undefined),
    freeBytes: (p) => run('freeBytes', { p }).catch(() => null),
    encoders: () => run('encoders', {}),
    /** One job: Swift answers {ok} or {ok:false, msg, cancelled?}; never throws for a failed conversion. */
    convert(job, ctx) {
      const id = next++;
      const signal = ctx && ctx.signal;
      if (signal && signal.aborted) return Promise.resolve({ ok: false, msg: 'cancelled', cancelled: true });
      const onAbort = () => {
        call('convertCancel', { id }).catch(() => {});
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const plain = {
        encoder: job.encoder, src: job.src, dst: job.dst, format: job.format, bitrate: job.bitrate ?? null,
        rate: job.rate || 0, segments: job.segments || [], gainDb: job.gainDb || 0, fadeOutSec: job.fadeOutSec || 0,
        totalSec: job.totalSec || 0, highpassHz: job.highpassHz || 0,
      };
      return run('convert', { id, job: plain, tmpDir: ctx.tmpDir }).then(
        (r) => (r && r.ok ? { ok: true } : { ok: false, msg: String((r && r.msg) || 'conversion failed'),
          ...(r && r.cancelled ? { cancelled: true } : {}) }),
        (e) => ({ ok: false, msg: e.message }),
      ).finally(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
      });
    },
    tick: macrotask,
  };
}
