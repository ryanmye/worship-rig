// N6a parity scenarios: the same importer runs (scan, import, resume, cancel, refused paths and output folders, the
// CLI) against any implementation, with every machine-specific value normalized, so the 1.x importer.mjs (base
// 43620c13), the new importer.mjs, the core over the Node adapter and the core over the in-memory adapter can be
// compared with one recorded golden (test/unit/exs/parity-golden.json, made by parity-golden.mjs from the base).
// Libraries are SYNTHETIC (fake-library.mjs: writer.mjs .exs + generated WAVs); converters are fakes that record
// their arguments and copy the input.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { buildLibrary } from './fake-library.mjs';
import { ffmpegArgs } from '../../../tools/exs/convert.mjs';
import { memoryAdapter } from './memory-adapter.mjs';
import { createImporterCore, scopedAdapter } from '../../../tools/exs/core.mjs';
import { nodeAdapter } from '../../../tools/exs/node-adapter.mjs';

const sha = (b) => crypto.createHash('sha1').update(b).digest('hex').slice(0, 12);

function recorders(T) {
  const log = path.join(T, 'calls.jsonl');
  const ff = path.join(T, 'rec-ffmpeg');
  fs.writeFileSync(ff, `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '-version') process.exit(0);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(['ffmpeg', ...a]) + '\\n');
const src = a[a.indexOf('-i') + 1];
const dst = a[a.length - 1];
setTimeout(() => { fs.copyFileSync(src, dst); }, Number(process.env.FAKE_FFMPEG_MS || 0));
`);
  const af = path.join(T, 'rec-afconvert');
  fs.writeFileSync(af, `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '-h') process.exit(0);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(['afconvert', ...a]) + '\\n');
fs.copyFileSync(a[a.length - 2], a[a.length - 1]);
`);
  fs.chmodSync(ff, 0o755);
  fs.chmodSync(af, 0o755);
  return { log, ff, af };
}

function walkReal(dir) {
  const out = [];
  const go = (d, rel) => {
    let ents;
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const p = path.join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out.push({ rel: r, dir: true });
        go(p, r);
      } else {
        const b = fs.readFileSync(p);
        out.push({ rel: r, size: b.length, sha: sha(b) });
      }
    }
  };
  go(dir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

function walkMemory(M, dir) {
  const out = [];
  const pre = `${dir}/`;
  for (const [k, v] of M.nodes) {
    if (!k.startsWith(pre)) continue;
    const rel = k.slice(pre.length);
    out.push(v.type === 'dir' ? { rel, dir: true } : { rel, size: v.data.length, sha: sha(v.data) });
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

/** Load a real folder tree (dirs, files, symlinks) into a memory adapter at the same absolute paths. */
export function loadInto(M, root) {
  M.put(root, { type: 'dir' });
  const go = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const st = fs.lstatSync(p);
      if (e.isSymbolicLink()) M.put(p, { type: 'symlink', target: fs.readlinkSync(p), mtimeMs: st.mtimeMs });
      else if (e.isDirectory()) {
        M.put(p, { type: 'dir', mtimeMs: st.mtimeMs });
        go(p);
      } else M.put(p, { type: 'file', data: new Uint8Array(fs.readFileSync(p)), mtimeMs: st.mtimeMs });
    }
  };
  go(root);
}

// ---------------------------------------------------------------- implementations

const ENV_KEYS = ['FFMPEG', 'AFCONVERT', 'FAKE_FFMPEG_MS'];

/** Implementation over the real filesystem: `importer` = an importer.mjs module, or `core: true` (core + node). */
function realImpl({ name, importer, cli, repoRoot, core = false }) {
  return {
    name, repoRoot, cli,
    prepare(L) {
      const rec = recorders(L.T);
      let api = importer;
      let violations = null;
      if (core) {
        const scoped = scopedAdapter({ ...nodeAdapter({ repoRoot }), sync: false }, {
          readRoots: [L.lib, path.join(L.T, 'nope')], outHome: L.out, cache: L.cache, repoRoot,
        });
        violations = scoped.violations;
        api = createImporterCore(scoped);
      }
      const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
      return {
        violations,
        scan: async (o) => api.scanLibrary(o),
        importInstruments: (o) => api.importInstruments(o),
        checkOutDir: async (o) => (core ? api.checkOutDir(o) : api.checkOutDir(o, repoRoot)),
        mode({ ffmpeg = true, afconvert = false, delayMs = 0 } = {}) {
          process.env.FFMPEG = ffmpeg ? rec.ff : L.noBin;
          process.env.AFCONVERT = afconvert ? rec.af : L.noBin;
          process.env.FAKE_FFMPEG_MS = String(delayMs);
        },
        calls() {
          let lines = [];
          try {
            lines = fs.readFileSync(rec.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
          } catch {
            /* none */
          }
          fs.rmSync(rec.log, { force: true });
          return lines;
        },
        snapshot: (dir) => walkReal(dir),
        readText: (p) => fs.readFileSync(p, 'utf8'),
        cliEnv: () => ({ ...process.env }),
        done() {
          for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        },
      };
    },
  };
}

/** The core over the in-memory adapter (the library is copied in; nothing it writes reaches the disk). */
function memoryImpl({ repoRoot, home }) {
  return {
    name: 'core+memory', repoRoot, memory: true,
    prepare(L) {
      let mode = { ffmpeg: true, afconvert: false, delayMs: 0 };
      let calls = [];
      const sleep = (ms, signal) => new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          resolve(true);
        }, { once: true });
      });
      const M = memoryAdapter({
        env: { home, cwd: '/', pid: 4242, cpus: 4, repoRoot },
        encoders: () => ({ ffmpeg: mode.ffmpeg, afconvert: mode.afconvert, ffmpegPath: mode.ffmpeg ? '/x/ffmpeg' : null }),
        convert: async (job, ctx, A) => {
          if (job.encoder !== 'ffmpeg') return { ok: false, msg: 'memory adapter: ffmpeg jobs only' };
          if (ctx.signal?.aborted) return { ok: false, msg: 'cancelled', cancelled: true };
          const { encoder, src, dst, ...o } = job;
          calls.push(['ffmpeg', ...ffmpegArgs(src, `${dst}.part${path.extname(dst)}`, o)]);
          if (mode.delayMs && (await sleep(mode.delayMs, ctx.signal))) return { ok: false, msg: 'cancelled', cancelled: true };
          if (ctx.signal?.aborted) return { ok: false, msg: 'cancelled', cancelled: true };
          await A.write(dst, await A.read(src));
          return { ok: true };
        },
      });
      loadInto(M, L.T);
      const scoped = scopedAdapter(M, { readRoots: [L.lib, path.join(L.T, 'nope')], outHome: L.out, cache: L.cache, repoRoot });
      const api = createImporterCore(scoped);
      return {
        M,
        violations: scoped.violations,
        scan: (o) => api.scanLibrary(o),
        importInstruments: (o) => api.importInstruments(o),
        checkOutDir: (o) => api.checkOutDir(o),
        mode(m = {}) {
          mode = { ffmpeg: true, afconvert: false, delayMs: 0, ...m };
        },
        calls() {
          const c = calls;
          calls = [];
          return c;
        },
        snapshot: (dir) => walkMemory(M, dir),
        readText: (p) => new TextDecoder().decode(M.nodes.get(p).data),
        done() {},
      };
    },
  };
}

export const impls = { realImpl, memoryImpl };

// ---------------------------------------------------------------- normalization

function normalizer(L, impl, home) {
  const pairs = [];
  const add = (from, to) => {
    if (from && !pairs.some(([f]) => f === from)) pairs.push([from, to]);
  };
  for (const p of [L.T, impl.repoRoot]) {
    try {
      add(fs.realpathSync(p), p === L.T ? '<T>' : '<REPO>');
    } catch {
      /* gone */
    }
  }
  add(L.T, '<T>');
  add(impl.repoRoot, '<REPO>');
  add(home, '<HOME>');
  pairs.sort((a, b) => b[0].length - a[0].length);
  const str = (s) => {
    for (const [f, t] of pairs) s = s.split(f).join(t);
    return s
      .replace(/\.probe-\d+\./g, '.probe-<PID>.')
      .replace(/\.old-\d+/g, '.old-<PID>')
      .replace(/in \d+\.\d s;/g, 'in <s> s;')
      .replace(/\/whole-[0-9a-f]{12}\.wav$/, '/whole-<sha1(src)>.wav') // convert.mjs: hashes the absolute source path
      .replace(/\/cut-\d+-[0-9a-z]+\.wav$/, '/cut-<pid>-<random>.wav');
  };
  const walk = (v) => {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k), walk(x)]));
    return v;
  };
  return walk;
}

/** The sample-index cache, with its clock values blanked. */
function cacheView(text) {
  const idx = JSON.parse(text);
  return { ...idx, builtAt: '<t>', roots: idx.roots.map((r) => ({ ...r, mtimeMs: r.mtimeMs == null ? null : '<m>' })) };
}

const sortCalls = (calls) => calls.map((c) => JSON.stringify(c)).sort().map((c) => JSON.parse(c));

// ---------------------------------------------------------------- scenarios

/**
 * Each scenario: (ctx, L, impl) → plain data. `nodeOnly`: needs real processes (the CLI, afconvert's slicing).
 * Results are normalized by the runner.
 */
export const SCENARIOS = [
  {
    name: 'scan',
    async run(c, L) {
      c.mode();
      const logs = [];
      const first = await c.scan({ roots: [L.lib], out: L.out, cache: L.cache, log: (s) => logs.push(s) });
      const again = await c.scan({ roots: [L.lib], out: L.out, cache: L.cache, log: (s) => logs.push(s) });
      const noLib = await c.scan({ roots: [path.join(L.T, 'nope')], out: L.out, cache: L.cache });
      c.mode({ ffmpeg: false });
      const noEnc = await c.scan({ roots: [L.lib], out: L.out, cache: L.cache });
      return { first, again, noLib, noEnc, logs, cache: cacheView(c.readText(L.cache)), out: c.snapshot(L.out) };
    },
  },
  {
    name: 'scan-missing-strings',
    lib: { missingStrings: true },
    async run(c, L) {
      c.mode();
      const logs = [];
      const r = await c.scan({ roots: [L.lib], out: L.out, cache: L.cache, reindex: true, log: (s) => logs.push(s) });
      return { r, logs };
    },
  },
  {
    name: 'import',
    async run(c, L) {
      c.mode();
      const events = [];
      const logs = [];
      const exs = (n) => path.join(L.lib, 'Sampler Instruments', `${n}.exs`);
      const r = await c.importInstruments({
        roots: [L.lib], out: L.out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 2,
        exsPaths: [exs('Test Grand Piano'), exs('Test Strings Ensemble')],
        onProgress: (e) => events.push(e), log: (s) => logs.push(s),
      });
      const calls = sortCalls(c.calls());
      const tree = c.snapshot(L.out);
      const manifests = Object.fromEntries(['test-grand-piano', 'test-strings-ensemble'].map((id) => [id,
        JSON.parse(c.readText(path.join(L.out, id, 'manifest.json')))]));
      const rescan = await c.scan({ roots: [L.lib], out: L.out, cache: L.cache });
      // the same instrument again: replaces the installed pack (old → .old-<pid> → removed)
      const again = await c.importInstruments({
        roots: [L.lib], out: L.out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 1,
        exsPaths: [exs('Test Grand Piano')], log: (s) => logs.push(s),
      });
      return { r, events, logs, calls, tree, manifests, rescan: rescan.instruments.map((i) => [i.id, i.installed]),
        again, treeAgain: c.snapshot(L.out), callsAgain: sortCalls(c.calls()) };
    },
  },
  {
    name: 'import-missing-samples',
    lib: { missingStrings: true },
    async run(c, L) {
      c.mode();
      const logs = [];
      const r = await c.importInstruments({
        roots: [L.lib], out: L.out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 2, log: (s) => logs.push(s),
        exsPaths: ['Test Strings Ensemble', 'Test Grand Piano'].map((n) => path.join(L.lib, 'Sampler Instruments', `${n}.exs`)),
      });
      return { r, logs, tree: c.snapshot(L.out) };
    },
  },
  {
    name: 'cancel-between-files',
    async run(c, L) {
      c.mode({ delayMs: 20 });
      const ctl = new AbortController();
      const events = [];
      const out = path.join(L.out, 'cancel-test');
      const r = await c.importInstruments({
        roots: [L.lib], out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 1, signal: ctl.signal,
        exsPaths: ['Test Grand Piano', 'Test Strings Ensemble'].map((n) => path.join(L.lib, 'Sampler Instruments', `${n}.exs`)),
        onProgress: (e) => {
          events.push(e);
          if (e.event === 'file' && e.done === 2) ctl.abort();
        },
      });
      return { r, events, calls: sortCalls(c.calls()), tree: c.snapshot(L.out) };
    },
  },
  {
    name: 'cancel-inside-a-conversion',
    async run(c, L) {
      c.mode({ delayMs: 400 });
      const ctl = new AbortController();
      const events = [];
      const t0 = Date.now();
      const r = await c.importInstruments({
        roots: [L.lib], out: L.out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 1, signal: ctl.signal,
        exsPaths: [path.join(L.lib, 'Sampler Instruments', 'Test Grand Piano.exs')],
        onProgress: (e) => {
          events.push(e);
          if (e.event === 'file' && e.done === 1) setTimeout(() => ctl.abort(), 60);
        },
      });
      c.calls(); // racy by nature (a killed converter may not have logged): not compared
      return { r, events, tree: c.snapshot(L.out), quick: Date.now() - t0 < 4000 };
    },
  },
  {
    name: 'refused',
    async run(c, L, impl) {
      c.mode();
      const exs = path.join(L.lib, 'Sampler Instruments', 'Test Grand Piano.exs');
      const base = { roots: [L.lib], out: L.out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 2, exsPaths: [exs] };
      const run = async (o) => {
        const r = await c.importInstruments({ ...base, ...o });
        return { error: r.error ?? null, ok: r.ok, estBytes: r.estBytes, freeBytes: r.freeBytes };
      };
      const outside = path.join(L.T, 'Elsewhere.exs');
      const out = {
        outside: await run({ exsPaths: [outside] }),
        traversal: await run({ exsPaths: [path.join(L.lib, 'Sampler Instruments', '..', '..', 'Elsewhere.exs')] }),
        relative: await run({ exsPaths: ['Sampler Instruments/Test Grand Piano.exs'] }),
        symlink: await run({ exsPaths: [path.join(L.lib, 'Sampler Instruments', 'Sneaky.exs')] }),
        notExs: await run({ exsPaths: [path.join(L.lib, 'Sampler Files', 'Test Piano', L.firstWav)] }),
        none: await run({ exsPaths: [] }),
        tooMany: await run({ exsPaths: Array.from({ length: 41 }, (_, i) => path.join(L.lib, `x${i}.exs`)) }),
        intoApp: await run({ out: path.join(impl.repoRoot, 'app', 'samples', 'gb') }),
        notAScanRoot: await run({ out: path.join(L.T, 'not-a-scan-root') }),
        relativeOut: await run({ out: 'relative/out' }),
        noSpace: await run({ freeBytes: 1024 }),
        checkOutDir: {},
      };
      for (const [k, p] of Object.entries({
        appSamples: path.join(impl.repoRoot, 'app', 'samples', 'gb'), app: path.join(impl.repoRoot, 'app'),
        tools: path.join(impl.repoRoot, 'tools', 'x'), userSamples: path.join(impl.repoRoot, 'user-samples', 'x'),
        repo: impl.repoRoot, home: L.out, root: '/',
      })) out.checkOutDir[k] = await c.checkOutDir(p);
      c.mode({ ffmpeg: false });
      out.noEncoder = await run({});
      out.tree = c.snapshot(L.out);
      c.calls();
      return out;
    },
    setup(L) {
      const outside = path.join(L.T, 'Elsewhere.exs');
      fs.copyFileSync(path.join(L.lib, 'Sampler Instruments', 'Test Grand Piano.exs'), outside);
      fs.symlinkSync(outside, path.join(L.lib, 'Sampler Instruments', 'Sneaky.exs'));
      L.firstWav = fs.readdirSync(path.join(L.lib, 'Sampler Files', 'Test Piano')).sort()[0];
    },
  },
  {
    name: 'afconvert',
    nodeOnly: true,
    async run(c, L) {
      c.mode({ ffmpeg: false, afconvert: true });
      const logs = [];
      const r = await c.importInstruments({
        roots: [L.lib], out: L.out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12, jobs: 2, log: (s) => logs.push(s),
        exsPaths: [path.join(L.lib, 'Sampler Instruments', 'Test Strings Ensemble.exs')],
      });
      return { r, logs, calls: sortCalls(c.calls()), tree: c.snapshot(L.out) };
    },
  },
  {
    name: 'cli',
    nodeOnly: true,
    cli: true,
    async run(c, L, impl) {
      c.mode();
      const cli = (args) => {
        const r = spawnSync(process.execPath, [impl.cli, '--root', L.lib, '--cache', L.cache, ...args], { encoding: 'utf8', env: c.cliEnv() });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
      };
      const out = path.join(L.T, 'cli-out');
      const steps = {
        list: cli(['--list']),
        dry: cli(['--dry', '--import', 'piano', '--out', out]),
        batch1: cli(['--import', 'Test Grand Piano', '--out', out, '--batch', '5', '--jobs', '2']),
        batch2: cli(['--import', 'Test Grand Piano', '--out', out, '--jobs', '2']),
        wav: cli(['--import', 'Test Strings', '--out', out, '--format', 'wav', '--no-levels', '--max-seconds', '0.05', '--id', 'strings-wav']),
        intoApp: cli(['--import', 'Test Grand Piano', '--out', path.join(impl.repoRoot, 'app', 'gb')]),
      };
      return { steps, calls: sortCalls(c.calls()), tree: c.snapshot(out) };
    },
  },
];

/**
 * Run every scenario that fits `impl` and return { name → normalized output } (plus `violations` per scenario when
 * the implementation runs through scopedAdapter).
 * @param {object} impl  realImpl(...) / memoryImpl(...)
 * @param {{ only?: string[], home: string }} o
 */
export async function runScenarios(impl, { only, home }) {
  const out = {};
  const violations = {};
  for (const s of SCENARIOS) {
    if (only && !only.includes(s.name)) continue;
    if (s.nodeOnly && impl.memory) continue;
    if (s.cli && !impl.cli) continue;
    const L = buildLibrary(s.lib || {});
    try {
      s.setup?.(L);
      const c = impl.prepare(L);
      try {
        const r = normalizer(L, impl, home)(await s.run(c, L, impl));
        for (const k of ['calls', 'callsAgain']) if (r[k]) r[k] = sortCalls(r[k]); // again: names were machine-specific
        out[s.name] = r;
        if (c.violations) violations[s.name] = normalizer(L, impl, home)(c.violations.map((v) => `${v.method} ${v.args.join(' | ')}`));
      } finally {
        c.done();
      }
    } finally {
      L.cleanup();
    }
  }
  return { out, violations };
}
