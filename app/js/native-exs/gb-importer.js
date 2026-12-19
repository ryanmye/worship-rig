// Lane N6b (NATIVE-GAPS N6 steps 2-4): the GarageBand / Logic importer's state machine for the native Mac app's
// importer page (app/exs-host.html). A port of importer-host.js `createGarageBandImporter` (Electron main) and of
// tools/exs/import-worker.mjs (its worker process), so window.rig.garageBand* answer with 1.x's shapes:
//   createGarageBandImporter(o)  importer-host.js's, line for line: opaque keys from the latest scan (no path leaves
//                                this page), the limits, one operation at a time, throttled progress snapshots,
//                                Stop with a grace period, a "worker" that dies → failed / worker-exit
//   pageWorker(core, o)          import-worker.mjs's protocol ({type:'scan'|'import'|'cancel'} in, {type:'progress'|
//                                'result'|'log'} out) over the importer core in this page; one request per worker, as
//                                one utilityProcess per request in 1.x. kill() aborts and "exits" at once.
// Pure: no DOM, no imports (the page passes keyOf = sha1Hex-based, and the core). test/unit/native-exs/gb-importer
// .test.mjs runs importer-host.test.mjs's scenarios against this port in Node and compares it with importer-host.js.

/** Size / count limits (importer-host.js LIMITS, unchanged). */
export const LIMITS = Object.freeze({
  maxPerImport: 40, maxTotalMb: 2048, scanTimeoutMs: 10 * 60 * 1000, cancelGraceMs: 5000,
});
const PROGRESS_MIN_MS = 100;

/**
 * importer-host.js keyOf: the first 16 hex of SHA-1 of the .exs path.
 * @param {(s: string) => string} sha1Hex @returns {(exsPath: string) => string}
 */
export const keyMaker = (sha1Hex) => (exsPath) => sha1Hex(String(exsPath)).slice(0, 16);

/**
 * The worker, in this page: import-worker.mjs's `handle` over `core` (createImporterCore over the Swift adapter).
 * @param {object} core  createImporterCore(adapter)
 * @param {{tick?: () => Promise<void>}} [o]
 * @returns {{post(m: object): void, onMessage(cb: Function): void, onExit(cb: Function): void, kill(): void,
 *   pid: number}}
 */
export function pageWorker(core, o = {}) {
  const abort = new AbortController();
  let onMsg = () => {};
  let onExit = () => {};
  let exited = false;
  let busy = null;
  const post = (m) => {
    if (!exited) onMsg(m);
  };
  const exit = (code) => {
    if (exited) return;
    exited = true;
    onExit(code);
  };
  const log = (line) => post({ type: 'log', line: String(line).slice(0, 2000) });
  // import-worker.mjs finish(): the process leaves 50 ms after its result (one request per process)
  const finish = () => {
    const later = o.later || ((fn) => setTimeout(fn, 50));
    later(() => exit(0));
  };

  async function handle(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'cancel') {
      abort.abort();
      return;
    }
    if (busy) return post({ type: 'result', ok: false, error: 'busy' });
    if (msg.type === 'scan') {
      busy = 'scan';
      try {
        const data = await core.scanLibrary({
          roots: msg.roots, out: msg.out, cache: msg.cache, reindex: !!msg.reindex, log,
        });
        post({ type: 'result', ok: true, data });
      } catch (e) {
        post({ type: 'result', ok: false, error: 'scan-failed', message: e.message });
      }
      return finish();
    }
    if (msg.type === 'import') {
      busy = 'import';
      try {
        const data = await core.importInstruments({
          exsPaths: msg.exsPaths, roots: msg.roots, out: msg.out, allowedOut: msg.allowedOut, cache: msg.cache,
          jobs: msg.jobs, signal: abort.signal, log, onProgress: (ev) => post({ type: 'progress', ...ev }),
        });
        post({ type: 'result', ok: data.ok, data, error: data.error });
      } catch (e) {
        log(e.stack || e.message);
        post({ type: 'result', ok: false, error: 'import-failed', message: e.message });
      }
      return finish();
    }
    post({ type: 'result', ok: false, error: 'unknown-request' });
    return undefined;
  }

  return {
    post: (m) => {
      // a message is a macrotask in 1.x (IPC): never run the request inside the caller's turn
      Promise.resolve().then(() => handle(m)).catch((e) => log(`worker: ${e && e.message}`));
    },
    onMessage: (cb) => {
      onMsg = cb;
    },
    onExit: (cb) => {
      onExit = cb;
    },
    // SIGTERM / SIGKILL: the run is told to stop (the core removes its work folder on abort) and the "process" is
    // gone for its owner at once; whatever the core still does afterwards reaches nobody
    kill: () => {
      abort.abort();
      exit(null);
    },
    pid: 0,
  };
}

/**
 * importer-host.js createGarageBandImporter, unchanged in behaviour.
 * @param {object} o
 * @param {() => object} o.spawn  a worker factory (pageWorker)
 * @param {(exsPath: string) => string} o.keyOf  keyMaker(sha1Hex)
 * @param {() => string} o.out  the output folder (the My Samples home)
 * @param {() => string[]} [o.allowedOut]  folders the output must be inside (the My Samples roots)
 * @param {string[]|null} [o.roots]  library roots (RIG_GB_LIBRARY); null = the Apple default locations
 * @param {string} [o.cache]  sample-index cache file
 * @param {number} [o.jobs]  parallel conversions (default: the core's defaultJobs())
 * @param {(snapshot: object) => void} [o.onProgress]  import progress (throttled to ≤ 10/s, state changes at once)
 * @param {(...a: any[]) => void} [o.log]
 * @param {() => number} [o.now]
 */
export function createGarageBandImporter(o) {
  const log = o.log || (() => {});
  const now = o.now || (() => Date.now());
  const keyOf = o.keyOf;
  let worker = null; // the one running worker
  let op = null; // 'scan' | 'import'
  let lastScan = new Map(); // key → {exsPath, name, estBytes, found}
  let job = null; // import snapshot (kept after the run, for status())
  let sentAt = 0;
  let sendTimer = null;
  let cancelTimer = null;

  function spawnWorker(onMessage, onExit) {
    const w = o.spawn();
    worker = w;
    let done = false;
    w.onMessage((m) => {
      if (m && m.type === 'log') return log('importer:', m.line);
      return onMessage(m);
    });
    w.onExit((code) => {
      if (done) return;
      done = true;
      if (worker === w) worker = null;
      onExit(code);
    });
    return w;
  }

  function snapshot() {
    return job ? JSON.parse(JSON.stringify(job)) : { state: 'idle', items: [] };
  }

  function push(force = false) {
    if (!o.onProgress || !job) return;
    const t = now();
    const send = () => {
      sendTimer = null;
      sentAt = now();
      try {
        o.onProgress(snapshot());
      } catch (err) {
        log('importer progress handler failed:', err && err.message);
      }
    };
    if (force || t - sentAt >= PROGRESS_MIN_MS) {
      if (sendTimer) clearTimeout(sendTimer);
      send();
    } else if (!sendTimer) sendTimer = setTimeout(send, PROGRESS_MIN_MS - (t - sentAt));
  }

  /** Scan the library. @returns {Promise<object>} as importer-host.js scan() */
  function scan({ reindex = false } = {}) {
    if (op) return Promise.resolve({ error: 'busy' });
    op = 'scan';
    return new Promise((resolve) => {
      let settled = false;
      const end = (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        op = null;
        resolve(r);
      };
      const w = spawnWorker((m) => {
        if (!m || m.type !== 'result') return;
        if (!m.ok) return end({ error: m.error || 'scan-failed', message: m.message });
        const d = m.data || {};
        const next = new Map();
        const instruments = (d.instruments || []).map((it) => {
          const key = keyOf(it.exsPath);
          next.set(key, { exsPath: it.exsPath, name: it.name, estBytes: it.estBytes || 0, found: it.found || 0 });
          const { exsPath, ...rest } = it; // never send absolute paths to the page
          return { key, ...rest };
        });
        lastScan = next;
        end({
          ok: true, out: d.out, roots: d.roots || [], encoder: d.encoder || {}, instruments,
          parseErrors: d.parseErrors || 0, truncated: !!d.truncated,
          limits: { maxPerImport: LIMITS.maxPerImport, maxTotalMb: LIMITS.maxTotalMb },
        });
      }, (code) => end({ error: 'worker-exit', message: `the importer stopped (exit ${code})` }));
      const timer = setTimeout(() => {
        w.kill();
        end({ error: 'timeout' });
      }, LIMITS.scanTimeoutMs);
      w.post({ type: 'scan', roots: o.roots || null, out: o.out(), cache: o.cache, reindex: !!reindex });
    });
  }

  /** Start importing `keys` (from the latest scan). @returns {{ok:true, total:number}|{error:string}} */
  function start(keys) {
    if (op) return { error: 'busy' };
    if (!Array.isArray(keys) || !keys.length) return { error: 'nothing-selected' };
    const uniq = [...new Set(keys)];
    if (uniq.length > LIMITS.maxPerImport) return { error: 'too-many' };
    const picked = [];
    for (const k of uniq) {
      if (typeof k !== 'string' || !lastScan.has(k)) return { error: 'unknown-instrument' };
      const it = lastScan.get(k);
      if (!it.found) return { error: 'no-samples' };
      picked.push({ key: k, ...it });
    }
    const est = picked.reduce((s, it) => s + it.estBytes, 0);
    if (est > LIMITS.maxTotalMb * 1048576) return { error: 'too-big' };
    op = 'import';
    if (cancelTimer) clearTimeout(cancelTimer);
    cancelTimer = null;
    const byPath = new Map(picked.map((it) => [it.exsPath, it.key]));
    job = {
      state: 'importing', error: null, startedAt: now(), finishedAt: null, current: -1, imported: 0, failed: 0,
      total: picked.length, format: null,
      items: picked.map((it) => ({ key: it.key, name: it.name, state: 'waiting', done: 0, files: 0 })),
    };
    const item = (i) => job.items[i];
    const finish = (state, error, message) => {
      if (!job || job.state !== 'importing') return;
      op = null;
      if (cancelTimer) clearTimeout(cancelTimer);
      cancelTimer = null;
      for (const it of job.items) {
        if (it.state === 'waiting' || it.state === 'converting') it.state = state === 'failed' ? 'failed' : 'cancelled';
      }
      job.state = state;
      job.error = error || null;
      if (message) job.message = String(message).slice(0, 300);
      job.finishedAt = now();
      job.imported = job.items.filter((it) => it.state === 'done').length;
      job.failed = job.items.filter((it) => it.state === 'failed').length;
      push(true);
    };
    spawnWorker((m) => {
      if (!m || !job) return;
      if (m.type === 'progress') {
        if (m.event === 'start' && Array.isArray(m.items)) {
          // the worker dedupes (GarageBand + Logic copies of one instrument): keep the items it will import
          const ks = new Set(m.items.map((x) => byPath.get(x.exsPath)).filter(Boolean));
          job.items = job.items.filter((it) => ks.has(it.key));
          job.total = job.items.length;
        } else if (m.event === 'instrument' && item(m.index)) {
          job.current = m.index;
          Object.assign(item(m.index), { state: 'converting', files: m.files || 0, done: 0 });
        } else if (m.event === 'file' && item(m.index)) {
          Object.assign(item(m.index), { done: m.done, files: m.files });
          return push();
        } else if (m.event === 'instrumentDone' && item(m.index)) {
          const it = item(m.index);
          it.state = m.ok ? 'done' : m.cancelled ? 'cancelled' : 'failed';
          if (m.ok) it.done = it.files;
          for (const f of ['notes', 'layers', 'missing', 'reason']) if (m[f] !== undefined) it[f] = m[f];
          if (m.message) it.message = String(m.message).slice(0, 300);
          job.imported = job.items.filter((x) => x.state === 'done').length;
          job.failed = job.items.filter((x) => x.state === 'failed').length;
        }
        return push(true);
      }
      if (m.type === 'result') {
        const d = m.data || {};
        if (d.format) job.format = d.format;
        if (!m.ok) return finish('failed', m.error || d.error || 'import-failed', m.message);
        return finish(d.cancelled || job.cancelling ? 'cancelled' : 'done');
      }
      return undefined;
    }, (code) => {
      if (job && job.state === 'importing') {
        if (job.cancelling) finish('cancelled');
        else finish('failed', 'worker-exit', `the importer stopped (exit ${code})`);
      }
      op = null;
    }).post({
      type: 'import', exsPaths: picked.map((it) => it.exsPath), roots: o.roots || null, out: o.out(),
      allowedOut: o.allowedOut ? o.allowedOut() : undefined, cache: o.cache, jobs: o.jobs,
    });
    push(true);
    return { ok: true, total: picked.length };
  }

  /** Stop the running import (finished instruments stay) or scan. @returns {{ok:boolean}} */
  function cancel() {
    if (op === 'scan' && worker) {
      worker.kill();
      return { ok: true };
    }
    if (op !== 'import' || !job || !worker) return { ok: false };
    job.cancelling = true;
    worker.post({ type: 'cancel' });
    const w = worker;
    // importer-host.js: a worker stuck in a long step gets killed after the grace period
    cancelTimer = setTimeout(() => w.kill(), LIMITS.cancelGraceMs);
    push(true);
    return { ok: true };
  }

  return {
    scan,
    start,
    cancel,
    /** @returns {object} the current (or last) import snapshot, {state:'idle'} before any */
    status: () => ({ ...snapshot(), busy: op }),
    /** The page is going away: stop the worker (it cancels and cleans up). */
    dispose() {
      if (sendTimer) clearTimeout(sendTimer);
      if (cancelTimer) clearTimeout(cancelTimer);
      if (worker) worker.kill();
      worker = null;
    },
  };
}
