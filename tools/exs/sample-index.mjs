// Finds the audio file an EXS sample chunk refers to. Stored paths point at the authoring machine, so resolution is
// by file name: (1) next to the .exs, (2) the stored absolute path if it exists here, (3) an index of every audio
// file under the sample roots (exact name, case-insensitive; ties broken by how many trailing folder names match
// the stored path), (4) same stem with another audio extension (Apple ships some libraries re-encoded as .caf).
// The index is built once and cached as JSON.
// N6a: the implementation is tools/exs/core.mjs (injected filesystem, so the native app's page runs the same code);
// this file is its synchronous Node API, unchanged for the CLI and the tests.
import os from 'node:os';
import {
  createImporterCore, defaultLocations, storedDirParts as storedDirPartsCore, INDEX_VERSION as IV, AUDIO_EXT as AE,
  MAX_INDEX_AGE_MS as MA,
} from './core.mjs';
import { nodeAdapter } from './node-adapter.mjs';

export const INDEX_VERSION = IV;
export const AUDIO_EXT = AE;
export const MAX_INDEX_AGE_MS = MA;

const LOC = defaultLocations(os.homedir());
export const DEFAULT_INSTRUMENT_ROOTS = LOC.instrumentRoots;
export const DEFAULT_SAMPLE_ROOTS = LOC.sampleRoots;
export const DEFAULT_CACHE = LOC.cache;

const core = createImporterCore(nodeAdapter());

/** Recursive file walk; skips unreadable dirs, dot-dirs and symlinked dirs (loop safety). */
export function walkFiles(root, accept) {
  return core.walkFiles(root, accept);
}

/** Index every audio file under `roots` by lower-cased file name. */
export function buildIndex(roots) {
  return core.buildIndex(roots);
}

/**
 * Load the cached index if it is for the same roots, their mtimes are unchanged and it is < 7 days old; else rebuild
 * and write the cache (best effort).
 * @returns {{ index:object, rebuilt:boolean }}
 */
export function loadOrBuildIndex(roots, cachePath = DEFAULT_CACHE, opts = {}) {
  return core.loadOrBuildIndex(roots, cachePath, opts);
}

/** Normalise a stored EXS path (may use ':' HFS separators or a trailing slash) into folder components. */
export const storedDirParts = storedDirPartsCore;

/** security S7: `p` resolves (realpath) inside one of `roots`. */
export function underRoots(p, roots) {
  return core.underRoots(p, roots);
}

/**
 * @param {{ fileName:string, path:string }} sample
 * @param {string} exsPath
 * @param {object} index
 * @param {{ roots?: string[] }} [opts]  S7: when given, an absolute sample path stored in the .exs is used only if it
 *   lies inside one of these roots (a third-party .exs could otherwise name any readable file, e.g. ~/.ssh keys);
 *   a stored path must always have an audio extension
 * @returns {{ path:string, how:string } | null}
 */
export function resolveSample(sample, exsPath, index, opts = {}) {
  return core.resolveSample(sample, exsPath, index, opts);
}
