// GarageBand / Logic (.exs) import as a module (v11-importer): everything tools/import-garageband.mjs used to do
// inline, so the CLI and the Mac app's in-app importer (tools/exs/import-worker.mjs, run off the main and renderer
// threads by importer-host.js) share one implementation. The CLI is a thin wrapper over this file and keeps its flags
// and output; the app calls scanLibrary() and importInstruments(), which add progress callbacks, an AbortSignal,
// path checks and size limits on top of the same discover → resolve → fitToBudget → importOne steps.
// N6a: the steps themselves live in tools/exs/core.mjs over an injected filesystem (the native app's page runs the
// same core over Swift primitives); this file binds the core to Node (tools/exs/node-adapter.mjs) and keeps the 1.x
// API: the scan side synchronous, importOne / importInstruments async.
// PERSONAL USE ONLY: converted Apple content stays on this Mac and is never bundled (docs/garageband-import.md).
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './core.mjs';
import { nodeAdapter, findFfmpeg, freeBytes, FFMPEG_DIRS } from './node-adapter.mjs';
import { hasAfconvert, hasFfmpeg } from './convert.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The Node adapter every function here runs over; its checkOutDir guards this checkout's (or app.asar's) app/. */
export const NODE_ADAPTER = nodeAdapter({ repoRoot: REPO_ROOT });
const core = C.createImporterCore(NODE_ADAPTER);

export const DEFAULT_OUT = C.defaultLocations(os.homedir()).out;
export const { EXIT_INCOMPLETE, LOSSY_HEADROOM_DB, APP_LIMITS } = C;
export { FFMPEG_DIRS, findFfmpeg, freeBytes };
export const { mb, sourceLabel, counts, select, dedupe, estOpts, fitToBudget, idCandidates, nameKey } = C;

/**
 * security S7: --out must not be inside <repo>/app (electron-builder would package personal Apple content).
 * @returns {{ error?: string, warn?: string }}
 */
export function checkOutDir(out, repoRoot = REPO_ROOT) {
  return core.checkOutDir(out, repoRoot);
}

/**
 * v11-importer: `dir` resolves (realpath of its existing prefix) to `root` or inside it. Used for the in-app output
 * folder, which must be one of the My Samples scan roots (or below one), so the automatic Rescan finds the packs.
 */
export function insideDir(dir, root) {
  return core.insideDir(dir, root);
}

/** Pick the encoder and output format for a run. Returns { encoder, format, bitrate, rate, note? } or { error }. */
export function chooseEncoder(o, { ffmpeg = hasFfmpeg(), afconvert = hasAfconvert() } = {}) {
  return C.chooseEncoder(o, { ffmpeg, afconvert });
}

/** Parse one .exs into a discover() entry (throws on unreadable / unparseable files). */
export function entryFor(exsPath, o = {}) {
  return core.entryFor(exsPath, o);
}

/** Find and parse every .exs under the instrument roots. */
export function discover(roots, o = {}) {
  return core.discover(roots, o);
}

/** Resolve every sample the plan needs. Returns Map(sampleIndex → {path,how}|null). */
export function resolvePlan(entry, index, roots) {
  return core.resolvePlan(entry, index, roots);
}

/**
 * EXSID: give each entry of one run its own folder id (`entry.id`): its own pack's folder if one exists, else the first
 * free candidate (core.mjs assignIds). Synchronous, like the rest of the scan side.
 */
export function assignIds(entries, out) {
  return core.assignIds(entries, out);
}

/** EXSID: what <out>/<id>/ holds for `entry`: 'free', 'own' (its own pack, a re-import) or 'taken'. */
export function folderState(out, id, entry) {
  return core.folderState(out, id, entry);
}

/**
 * Convert (resumably) and install one instrument (core.mjs importOne over Node).
 * @returns {Promise<{ ok:boolean, incomplete?:boolean, cancelled?:boolean, reason?:string, dir?:string,
 *   manifest?:object, missing?:number, failures?:string[] }>}
 */
export function importOne(entry, o, st, log) {
  return core.importOne(entry, o, st, log);
}

/** Instrument + sample roots: `roots` (like the CLI's --root, used for both) or the Apple default locations. */
export function libraryRoots(roots) {
  return core.libraryRoots(roots);
}

/** In-app encoder choice: ffmpeg (also from Homebrew's folder, see findFfmpeg) → mp3; else afconvert → m4a. */
export function appEncoder() {
  return core.appEncoder();
}

/**
 * Scan the library for the Settings › My Samples importer (synchronous; core.mjs scanLibrary).
 * @param {{ roots?: string[]|null, out: string, cache?: string, reindex?: boolean, maxMb?: number,
 *   log?: (s:string)=>void }} o
 * @returns {{ roots:{path:string, exists:boolean}[], encoder:object, out:string, instruments:object[],
 *   parseErrors:number, truncated:boolean }}
 */
export function scanLibrary(o) {
  return core.scanLibrary(o);
}

/**
 * Import instruments chosen in the app (core.mjs importInstruments over Node).
 * @returns {Promise<{ ok:boolean, error?:string, cancelled?:boolean, results:object[] }>}
 */
export function importInstruments(o) {
  return core.importInstruments(o);
}

/** Parallel conversions in the app: leave two cores for the audio and the UI (the CLI uses all of them, max 8). */
export function defaultJobs(cpus = os.cpus()?.length || 2) {
  return C.defaultJobs(cpus);
}
