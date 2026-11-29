// The importer core's adapter over Node (N6a): node:fs (synchronous, as 1.x's importer was, so importer.mjs and
// sample-index.mjs keep their synchronous API), convert.mjs's ffmpeg / afconvert job runner and the ffmpeg lookup.
// The CLI (tools/import-garageband.mjs via importer.mjs) and the Electron worker (import-worker.mjs) use it; the Mac
// app's native page gives the core Swift primitives with the same contract instead (docs/garageband-import.md
// "Importer core (N6a)"). This adapter does not enforce the scope rules (1.x's trust model: the worker is Node with
// full disk access); core.mjs scopedAdapter() does, and the parity tests run the core through it.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { hasAfconvert, hasFfmpeg, convertFile } from './convert.mjs';

/**
 * Where ffmpeg is installed when it isn't on PATH (v11-importer). A Mac app started from Finder gets launchd's PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin), which never has Homebrew's /opt/homebrew/bin (Apple silicon) or /usr/local/bin
 * (Intel), so `brew install ffmpeg` would look "missing" in the app although the CLI finds it in Terminal.
 */
export const FFMPEG_DIRS = Object.freeze(['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']);

/**
 * The ffmpeg binary to use: $FFMPEG when set (tests, or a custom build), else `ffmpeg` on PATH, else the first of
 * FFMPEG_DIRS that has an executable ffmpeg. null when there is none.
 * @param {{ env?: object, dirs?: readonly string[], onPath?: () => boolean }} [o]
 * @returns {string|null}
 */
export function findFfmpeg({ env = process.env, dirs = FFMPEG_DIRS, onPath = hasFfmpeg } = {}) {
  if (env.FFMPEG) return onPath() ? env.FFMPEG : null;
  if (onPath()) return 'ffmpeg';
  for (const d of dirs) {
    const p = path.join(d, 'ffmpeg');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** Free bytes on the volume that holds `dir` (or its nearest existing parent); null when unknown. */
export function freeBytes(dir) {
  let d = path.resolve(dir);
  for (;;) {
    try {
      const s = fs.statfsSync(d);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      const up = path.dirname(d);
      if (up === d) return null;
      d = up;
    }
  }
}

function linkOrCopy(src, dst) {
  try {
    fs.linkSync(src, dst);
  } catch {
    fs.copyFileSync(src, dst);
  }
}

const typeOf = (e) => (e.isDirectory() ? 'dir' : e.isFile() ? 'file' : e.isSymbolicLink() ? 'symlink' : 'other');

/**
 * @param {{ repoRoot?: string|null, home?: string, cwd?: string, pid?: number, cpus?: number }} [env]  defaults: this
 *   process (os.homedir(), process.cwd(), process.pid, os.cpus())
 * @returns {object} a synchronous adapter (`sync: true`) for core.mjs createImporterCore()
 */
export function nodeAdapter(env = {}) {
  return {
    sync: true,
    env: {
      home: env.home ?? os.homedir(),
      get cwd() {
        return env.cwd ?? process.cwd(); // read on every use, as path.resolve does
      },
      pid: env.pid ?? process.pid,
      cpus: env.cpus ?? (os.cpus()?.length || 2),
      repoRoot: env.repoRoot ?? null,
    },
    list: (dir) => fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, type: typeOf(e) })),
    stat: (p) => {
      const s = fs.statSync(p);
      return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDir: s.isDirectory() };
    },
    read: (p) => fs.readFileSync(p),
    realpath: (p) => fs.realpathSync(p),
    mkdir: (p) => {
      fs.mkdirSync(p, { recursive: true });
    },
    write: (p, data) => fs.writeFileSync(p, data),
    rename: (a, b) => fs.renameSync(a, b),
    remove: (p) => fs.rmSync(p, { recursive: true, force: true }),
    link: linkOrCopy,
    freeBytes,
    /** convert.mjs reads $FFMPEG on every call: point it at a Homebrew ffmpeg that isn't on PATH (v11-importer). */
    encoders: () => {
      const ff = findFfmpeg();
      if (ff && ff !== 'ffmpeg' && !process.env.FFMPEG) process.env.FFMPEG = ff;
      return { ffmpeg: !!ff, afconvert: hasAfconvert(), ffmpegPath: ff };
    },
    convert: (job, ctx) => {
      const { encoder, src, dst, ...o } = job;
      return convertFile(encoder, src, dst, { ...o, signal: ctx.signal }, ctx.tmpDir, ctx.cache);
    },
    tick: () => new Promise((r) => setImmediate(r)),
  };
}
