// GarageBand / Logic importer core (N6a, NATIVE-GAPS N6 step 1): the orchestration that importer.mjs and
// sample-index.mjs used to do with node:fs (library walk, sample index + cache, sample resolution with the S7 path
// checks, plan / budget, the convert jobs, install + manifest, checkOutDir, limits, cancel, progress), over an
// INJECTED adapter. No node:* import, so the native app's importer page can load it in WebKit next to the unchanged
// parser / layout / mapping modules; the CLI and Electron run it over tools/exs/node-adapter.mjs.
//
// Two ways to drive it. Every filesystem step is a generator that `yield`s the adapter call's result:
//   - an adapter with `sync: true` returns plain values, and createImporterCore() then runs the scan-side operations
//     synchronously (runSync). importer.mjs / sample-index.mjs keep their 1.x synchronous API that way;
//   - any other adapter may return Promises, and every operation returns a Promise (runAsync). The Mac app's page.
// importOne / importInstruments are always async. The adapter API, its scope rules and error shapes are documented in
// docs/garageband-import.md "Importer core (N6a)" and CONTRACT_CHANGES "N6a: importer core".
// PERSONAL USE ONLY: converted Apple content stays on this Mac and is never bundled (docs/garageband-import.md).
import P from './posix-path.mjs';
import { sha1Hex } from './sha1.mjs';
import { parseExs, ExsFormatError } from './parser.mjs';
import {
  planInstrument, manifestEntry, estimateBytes, sourceKey, zoneSlice, planSegments, autoMaxSeconds, PIANO_RE,
  slugify, legacySlug, slugLoses, nameHash, withSuffix,
} from './mapping.mjs';

// EXSID: sha1Hex moved to sha1.mjs (mapping.mjs's slugify needs it too); re-exported unchanged
export { sha1Hex };

// ---------------------------------------------------------------- drivers

/**
 * Run a core generator to completion with a synchronous adapter. A yielded Promise is a bug (async adapter).
 * @template T @param {Generator<any, T, any>} it @returns {T}
 */
export function runSync(it) {
  let r = it.next();
  while (!r.done) {
    if (r.value && typeof r.value.then === 'function') {
      // n6a-skeptic F2: handle it, or a later rejection is an unhandledRejection (fatal in Node by default)
      r.value.then(undefined, () => {});
      it.return?.();
      throw new Error('runSync: the adapter returned a Promise (use an async adapter without sync:true)');
    }
    r = it.next(r.value);
  }
  return r.value;
}

/**
 * Run a core generator with an adapter that may return Promises: a rejection is thrown back into the generator at
 * its `yield`, so the generator's own try/catch sees adapter errors exactly as with a throwing sync adapter.
 * @template T @param {Generator<any, T, any>} it @returns {Promise<T>}
 */
export async function runAsync(it) {
  let r = it.next();
  while (!r.done) {
    let v;
    try {
      v = await r.value;
    } catch (e) {
      r = it.throw(e);
      continue;
    }
    r = it.next(v);
  }
  return r.value;
}

// ---------------------------------------------------------------- constants

export const INDEX_VERSION = 2;
export const AUDIO_EXT = new Set(['.wav', '.wave', '.aif', '.aiff', '.aifc', '.caf', '.m4a', '.mp3', '.sd2']);
export const MAX_INDEX_AGE_MS = 7 * 24 * 3600 * 1000;
export const EXIT_INCOMPLETE = 3;

/**
 * Encoder → formats it can produce. `native` (N6a, for N6b): the Mac app's own converter (AVFoundation decode, AAC or
 * 16-bit WAV encode, resampled to 48 kHz), which an adapter announces with `encoders().native`. Node never does.
 */
export const FORMATS = { ffmpeg: ['mp3', 'm4a', 'wav'], afconvert: ['m4a', 'wav'], native: ['m4a', 'wav'] };
const FALLBACKS = { ffmpeg: ['mp3', 'm4a', 'wav'], afconvert: ['m4a', 'wav'], native: ['m4a', 'wav'] };
/** Encoders whose jobs run in parallel (`st.jobs`); afconvert is synchronous and keeps one source cached at a time. */
const parallel = (encoder) => encoder !== 'afconvert';

// DC_PACKS: four packs (claverotor, learner-s-piano, record-collection-grand, rise-above-piano) tripped the
// importer's own --validate DC-offset check (|dc|/peak > 5e-4). Mirrors tools/samples/process-musyngkite.mjs's S2
// fix: a 10 Hz high-pass ahead of the rest of the chain removes the bias without touching the audible band (2-pole,
// -0.1 dB at 27.5 Hz). Every conversion job carries `highpassHz: HPF_HZ`; convert.mjs's ffmpegArgs inserts the
// filter right after each segment's trim and before loudness/fade (process-musyngkite.mjs's order), so this stays
// one ffmpeg pass. afconvert ignores it: every DC-offset pack in the first real run was an ffmpeg import. The maths
// a native converter must reproduce: tools/exs/convert-vectors.json (N6a).
export const HPF_HZ = 10;

// Lossy encoders overshoot the source peak: libmp3lame at 160 kb/s turned Yamaha's 0.00 dBFS 107_B6KM56_H.wav into a
// +0.22 dBFS mp3 (clipped). mp3/m4a output is therefore lowered by this much, uniformly across the instrument, so the
// layers keep their relative levels; the overall level is gainTrim's job (tools/calibrate.mjs). WAV output is untouched.
export const LOSSY_HEADROOM_DB = 1;

/** Size / count limits of the in-app importer (the CLI has none: it is run by hand). */
export const APP_LIMITS = Object.freeze({
  /** instruments listed by one scan (a full GarageBand + Logic library has a few hundred) */
  maxListed: 3000,
  /** instruments per import run */
  maxPerImport: 40,
  /** estimated converted size of one run, MB */
  maxTotalMb: 2048,
  /** per-instrument --max-mb (thinning, as the CLI's default) */
  maxMbPerInstrument: 120,
  /** free disk space kept after the estimate, MB */
  spareMb: 256,
});

/**
 * The Apple library locations, the index cache and the default output folder for a home folder.
 * @param {string} home
 */
export function defaultLocations(home) {
  return {
    instrumentRoots: [
      '/Library/Application Support/GarageBand/Instrument Library',
      '/Library/Application Support/Logic/Sampler Instruments',
      P.join(home, 'Music/Audio Music Apps/Sampler Instruments'),
    ],
    sampleRoots: [
      '/Library/Application Support/GarageBand/Instrument Library', // includes Sampler/Sampler Files
      '/Library/Application Support/Logic/EXS Factory Samples',
      '/Library/Application Support/Logic/Sampler Instruments',
      P.join(home, 'Music/Audio Music Apps/Samples'),
      P.join(home, 'Music/Audio Music Apps/Sampler Instruments'),
    ],
    cache: P.join(home, 'Library/Caches/worship-rig-exs-index.json'),
    out: P.join(home, 'Music', 'Worship Rig', 'Samples'),
  };
}

const envOf = (A) => A.env || {};
const locationsOf = (A) => defaultLocations(envOf(A).home || '/');

// ---------------------------------------------------------------- small pure helpers

export const mb = (b) => `${(b / 1048576).toFixed(b < 10 * 1048576 ? 1 : 0)} MB`;

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true }); // as fs.readFileSync(p, 'utf8'): a BOM is kept
const text = (bytes) => (typeof bytes === 'string' ? bytes : utf8.decode(bytes));

function originOf(p) {
  if (p.includes('/GarageBand/') || p.includes('/Instrument Library/')) return 'GarageBand';
  if (p.includes('/Logic/') || p.includes('Audio Music Apps')) return 'Logic';
  return 'EXS';
}

/** Short, machine-independent description of where an .exs came from, for the manifest's `source`. */
export function sourceLabel(exsPath, origin) {
  const m = /(?:^|\/)((?:Sampler Instruments|Instrument Library)\/.*)$/.exec(exsPath.split(P.sep).join('/'));
  return `${origin} ${m ? m[1] : P.basename(exsPath)}`;
}

/**
 * Pick the encoder and output format for a run. Returns { encoder, format, bitrate, rate, note? } or { error }.
 * `native` (an adapter's own converter, N6b) ranks after ffmpeg and before afconvert.
 */
export function chooseEncoder(o, { ffmpeg, afconvert, native = false }) {
  let encoder = o.encoder;
  if (encoder === 'auto') encoder = ffmpeg ? 'ffmpeg' : native ? 'native' : afconvert ? 'afconvert' : null;
  if (encoder === 'native' && !native) return { error: 'The built-in converter is not available here.' };
  if (!encoder) return { error: 'Neither ffmpeg nor afconvert was found. Install ffmpeg (brew install ffmpeg), or run on a Mac (afconvert ships with macOS). --list, --dry and --dump work anywhere.' };
  if (encoder === 'ffmpeg' && !ffmpeg) return { error: 'ffmpeg not found (brew install ffmpeg), or use --encoder afconvert.' };
  if (encoder === 'afconvert' && !afconvert) return { error: 'afconvert not found. It ships with macOS; elsewhere install ffmpeg and use --encoder ffmpeg.' };
  let format = o.format || (encoder === 'ffmpeg' ? 'mp3' : 'm4a');
  let note;
  if (!FORMATS[encoder].includes(format)) {
    note = `${encoder} cannot write ${format}; using m4a (install ffmpeg for mp3)`;
    format = 'm4a';
  }
  const bitrate = o.bitrate || (format === 'm4a' ? 192000 : 160000);
  const rate = o.rate || (format === 'mp3' && encoder === 'ffmpeg' ? 48000 : 0);
  if (encoder === 'native') return { encoder, format, bitrate, rate: o.rate || 48000, note };
  return { encoder, format, bitrate, rate: encoder === 'ffmpeg' ? rate : 0, note };
}

/** Parallel conversions in the app: leave two cores for the audio and the UI (the CLI uses all of them, max 8). */
export function defaultJobs(cpus = 2) {
  return Math.max(1, Math.min(4, cpus - 2));
}

/** Normalise a stored EXS path (may use ':' HFS separators or a trailing slash) into folder components. */
export function storedDirParts(p) {
  if (!p) return [];
  const s = p.includes('/') ? p : p.replace(/:/g, '/');
  return s.split('/').filter(Boolean).map((x) => x.toLowerCase());
}

const isAudio = (name) => AUDIO_EXT.has(P.extname(name).toLowerCase());

function trailingMatch(candidate, storedParts) {
  const parts = P.dirname(candidate).split(P.sep).filter(Boolean).map((x) => x.toLowerCase());
  let n = 0;
  while (n < parts.length && n < storedParts.length && parts[parts.length - 1 - n] === storedParts[storedParts.length - 1 - n]) n++;
  return n;
}

export function counts(res) {
  let ok = 0;
  for (const v of res.values()) if (v) ok++;
  return { ok, total: res.size };
}

/** --import texts are case-insensitive substrings, except that an exact name match wins over substring matches. */
export function select(found, o) {
  const pick = new Set();
  for (const t of o.imports.map((s) => s.toLowerCase())) {
    const exact = found.filter((f) => f.name.toLowerCase() === t);
    for (const f of exact.length ? exact : found.filter((f) => f.name.toLowerCase().includes(t))) pick.add(f);
  }
  if (o.pianos) for (const f of found) if (PIANO_RE.test(f.name)) pick.add(f);
  return found.filter((f) => pick.has(f));
}

/** EXSID: the instrument's identity: its .exs name, NFC, case-folded (APFS and --import ignore case). */
export const nameKey = (name) => String(name || '').normalize('NFC').toLowerCase();

/**
 * Same instrument name in several places (GarageBand + Logic copies) → keep the one with most resolved samples.
 * EXSID: keyed by nameKey, not by id. 1.x keyed by id, so different names with one id ("Piano!" / "Piano?", or every
 * all-Japanese name → "instrument") silently kept only one; those now all stay and assignIds gives each its own id.
 */
export function dedupe(entries) {
  const by = new Map();
  for (const e of entries) {
    const k = nameKey(e.name);
    const prev = by.get(k);
    if (!prev || e.resolvedCount > prev.resolvedCount) by.set(k, e);
  }
  return [...by.values()];
}

/** The .exs name a pack's manifest `source` label ends with (sourceLabel: "<origin> <…/>Name.exs"), as a nameKey. */
const sourceKeyOf = (label) => nameKey(String(label).replace(/^\S+ /, '').split('/').pop().replace(/\.exs$/i, ''));

/**
 * EXSID: the ids an entry may take, in order. `legacy` (the 1.x slug, when it differs) is only ever adopted, never
 * allocated; then the id slugify gives; then, for a name that kept 1.x's id, that id + `-<nameHash>`; then `-2` …
 */
export function idCandidates(name) {
  const primary = slugify(name);
  const legacy = legacySlug(name);
  const hashed = slugLoses(name) ? primary : withSuffix(primary, nameHash(name));
  const ids = [primary];
  if (hashed !== primary) ids.push(hashed);
  const numberedFrom = ids.length;
  for (let n = 2; n <= 99; n++) ids.push(withSuffix(hashed, String(n)));
  return { legacy: legacy !== primary ? legacy : null, ids, numberedFrom };
}

/**
 * EXSID: what <out>/<id>/ holds for `entry`: 'free' (nothing), 'own' (an importer pack whose single instrument came
 * from an .exs of the same name: a re-import, also of the GarageBand / Logic twin dedupe treats as the same) or
 * 'taken' (another instrument's pack, a hand-made pack, a patch-pack folder, anything unreadable). Never overwrite
 * 'taken'. An empty folder (nothing but a .DS_Store) is 'free'. `seen` caches one read per folder.
 */
function* folderStateG(A, out, id, entry, seen = new Map()) {
  if (!seen.has(id)) {
    let st = null;
    if (yield* existsG(A, P.join(out, id))) {
      st = { src: null };
      try {
        const list = JSON.parse(text(yield A.read(P.join(out, id, 'manifest.json')))).instruments;
        const one = Array.isArray(list) && list.length === 1 ? list[0] : null;
        if (typeof one?.source === 'string') st.src = sourceKeyOf(one.source);
      } catch {
        /* no manifest or not ours: taken */
      }
      // exsid-skeptic F1: an empty folder (or one Finder left a .DS_Store in) holds nothing to protect, and 1.x
      // refilled it; calling it taken would send a re-import to a new id, away from the songs that use this one
      if (st.src === null) {
        try {
          if ((yield A.list(P.join(out, id))).every((e) => e.name === '.DS_Store')) st = null;
        } catch {
          /* not a readable folder: taken */
        }
      }
    }
    seen.set(id, st);
  }
  const st = seen.get(id);
  return !st ? 'free' : st.src !== null && st.src === nameKey(entry.name) ? 'own' : 'taken';
}

/**
 * EXSID: give every entry of one run its own id (`entry.id`), so no import overwrites another instrument's folder:
 *   1. adopt: an entry whose own pack is already at one of its ids keeps that folder (a re-import updates it in
 *      place, so songs that use `user:<id>` keep working). That includes the 1.x id of a name that now gets a hash
 *      (a pack 1.x put at "instrument" stays there on re-import);
 *   2. allocate, in run order: the first candidate no other entry of this run took whose folder is free.
 * Without `out` (no folder to look at) only the in-run rule applies.
 */
function* assignIdsG(A, entries, out) {
  const claimed = new Set();
  const seen = new Map();
  const state = (id, e) => (out ? folderStateG(A, out, id, e, seen) : (function* () { return 'free'; })());
  const cands = new Map(entries.map((e) => [e, idCandidates(e.name)]));
  for (const e of entries) {
    e.id = undefined;
    const { legacy, ids, numberedFrom } = cands.get(e);
    const all = legacy ? [legacy, ...ids] : ids;
    for (let i = 0; i < all.length; i++) {
      const st = yield* state(all[i], e);
      if (st === 'own' && !claimed.has(all[i])) {
        e.id = all[i];
        claimed.add(all[i]);
        break;
      }
      // the numbered ids are handed out in order, so the first free one ends the search
      if (st === 'free' && i - (legacy ? 1 : 0) >= numberedFrom) break;
    }
  }
  for (const e of entries) {
    if (e.id) continue;
    for (const id of cands.get(e).ids) {
      if (!claimed.has(id) && (yield* state(id, e)) === 'free') {
        e.id = id;
        claimed.add(id);
        break;
      }
    }
    if (!e.id) throw new Error(`no free id for ${e.name} under ${out} (100 tried)`);
  }
  return entries;
}

export const estOpts = (st) => ({ bitrate: st.bitrate, rate: st.rate, maxSeconds: st.maxSeconds });

/** Re-plan with thinner layers until the estimate fits in maxMb (minor-third grid first, then evenly). */
export function fitToBudget(entry, st, log) {
  if (!st.maxMb) return;
  const budget = st.maxMb * 1048576;
  const est = () => estimateBytes(entry.plan.layers, entry.parsed.samples, st.format, estOpts(st));
  const before = est();
  if (before <= budget) return;
  const most = Math.max(...entry.plan.layers.map((L) => L.picks.length));
  for (let n = Math.min(most - 1, 30); n >= 4; n = n > 30 ? 30 : n - 2) {
    entry.plan = planInstrument(entry.parsed, { name: entry.name, maxNotesPerLayer: n });
    if (est() <= budget) break;
  }
  log(`  ~${mb(before)} > --max-mb ${st.maxMb}: thinned to ≤ ${Math.max(...entry.plan.layers.map((L) => L.picks.length))} notes per layer (~${mb(est())})`);
}

/** Instrument + sample roots: `roots` (like the CLI's --root, used for both) or the Apple default locations. */
export function libraryRoots(roots, env = {}) {
  const r = Array.isArray(roots) && roots.length ? roots.map((p) => P.resolveFrom(env.cwd || '/', p)) : null;
  const d = defaultLocations(env.home || '/');
  return { instRoots: r || d.instrumentRoots.slice(), sampleRoots: r || d.sampleRoots.slice() };
}

/** The encoder facts the dialog needs (plain data). */
function publicEncoder(enc) {
  return {
    encoder: enc.encoder || null, format: enc.format || null, ffmpeg: !!enc.ffmpeg, afconvert: !!enc.afconvert,
    ...(enc.native ? { native: true } : {}), error: enc.error ? 'no-encoder' : null,
  };
}

const headroomDb = (st) => (st.format === 'wav' ? 0 : LOSSY_HEADROOM_DB);

const settingsKey = (st) => JSON.stringify({ v: 4, headroomDb: headroomDb(st), keepLevels: st.keepLevels !== false, encoder: st.encoder, format: st.format, bitrate: st.bitrate, rate: st.rate, maxSeconds: st.maxSeconds });

// ---------------------------------------------------------------- filesystem steps (generators over the adapter)

function* existsG(A, p) {
  try {
    yield A.stat(p);
    return true;
  } catch {
    return false;
  }
}

function* isFileG(A, p) {
  try {
    return !!(yield A.stat(p)).isFile;
  } catch {
    return false;
  }
}

function* fileSizeG(A, p) {
  try {
    return (yield A.stat(p)).size;
  } catch {
    return 0;
  }
}

function* readTextG(A, p) {
  return text(yield A.read(p));
}

/** Recursive file walk; skips unreadable dirs, dot-dirs and symlinked dirs (loop safety). */
function* walkFilesG(A, root, accept) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let ents;
    try {
      ents = yield A.list(dir);
    } catch {
      continue;
    }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const p = P.join(dir, e.name);
      if (e.type === 'dir') stack.push(p);
      else if ((e.type === 'file' || e.type === 'symlink') && accept(e.name, p)) out.push(p);
    }
  }
  return out.sort();
}

function* rootStampG(A, roots) {
  const out = [];
  for (const r of roots) {
    try {
      out.push({ root: r, mtimeMs: Math.round((yield A.stat(r)).mtimeMs) });
    } catch {
      out.push({ root: r, mtimeMs: null });
    }
  }
  return out;
}

function* buildIndexG(A, roots) {
  const files = {};
  let count = 0;
  for (const r of roots) {
    for (const p of yield* walkFilesG(A, r, isAudio)) {
      const k = P.basename(p).toLowerCase();
      (files[k] ||= []).includes(p) || files[k].push(p);
      count++;
    }
  }
  return { version: INDEX_VERSION, builtAt: Date.now(), roots: yield* rootStampG(A, roots), count, files };
}

/**
 * Load the cached index if it is for the same roots, their mtimes are unchanged and it is < 7 days old; else rebuild
 * and write the cache (best effort).
 */
function* loadOrBuildIndexG(A, roots, cachePath, { rebuild = false, log = () => {} } = {}) {
  cachePath = cachePath || locationsOf(A).cache;
  if (!rebuild) {
    try {
      const idx = JSON.parse(yield* readTextG(A, cachePath));
      const fresh = idx.version === INDEX_VERSION && Date.now() - idx.builtAt < MAX_INDEX_AGE_MS && JSON.stringify(idx.roots) === JSON.stringify(yield* rootStampG(A, roots));
      if (fresh) return { index: idx, rebuilt: false };
    } catch {
      /* no cache */
    }
  }
  log(`indexing audio files under ${roots.length} folder(s)…`);
  const index = yield* buildIndexG(A, roots);
  try {
    yield A.mkdir(P.dirname(cachePath));
    yield A.write(cachePath, JSON.stringify(index));
  } catch (e) {
    log(`(could not write index cache ${cachePath}: ${e.message})`);
  }
  return { index, rebuilt: true };
}

/** security S7: `p` resolves (realpath) inside one of `roots`. */
function* underRootsG(A, p, roots) {
  let real;
  try {
    real = yield A.realpath(p);
  } catch {
    return false;
  }
  for (const r of roots) {
    try {
      const rr = yield A.realpath(r);
      if (real === rr || real.startsWith(rr.endsWith(P.sep) ? rr : rr + P.sep)) return true;
    } catch {
      /* missing root */
    }
  }
  return false;
}

function* bestG(A, all, storedParts, exsDir) {
  const cands = [];
  for (const c of all || []) if (yield* isFileG(A, c)) cands.push(c); // the cached index may be stale
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0];
  const scored = cands.map((c) => ({ c, s: trailingMatch(c, storedParts) * 10 + (exsDir && c.startsWith(exsDir) ? 1 : 0) }));
  scored.sort((a, b) => b.s - a.s || a.c.length - b.c.length || (a.c < b.c ? -1 : 1));
  return scored[0].c;
}

/**
 * Resolve the audio file of an EXS sample chunk: next to the .exs, the stored absolute path (S7: only inside `roots`
 * and with an audio extension), the index by name, then the same stem with another audio extension.
 */
function* resolveSampleG(A, sample, exsPath, index, { roots } = {}) {
  const fileName = P.basename(String(sample.fileName || sample.name || '').replace(/:/g, '/'));
  if (!fileName) return null;
  const exsDir = P.dirname(exsPath);
  const local = P.join(exsDir, fileName);
  if (yield* isFileG(A, local)) return { path: local, how: 'next to .exs' };
  if (sample.path) {
    const stored = P.join(sample.path.includes('/') ? sample.path : '/' + sample.path.replace(/:/g, '/'), fileName);
    const allowed = isAudio(stored) && (!roots || (yield* underRootsG(A, stored, roots)));
    if (P.isAbsolute(stored) && allowed && (yield* isFileG(A, stored))) return { path: stored, how: 'stored path' };
  }
  const parts = storedDirParts(sample.path);
  const files = index?.files || {};
  const exact = yield* bestG(A, files[fileName.toLowerCase()], parts, exsDir);
  if (exact) return { path: exact, how: 'index (name)' };
  const stem = fileName.replace(/\.[^.]+$/, '').toLowerCase();
  const alts = [];
  for (const ext of AUDIO_EXT) if (files[stem + ext]) alts.push(...files[stem + ext]);
  const alt = yield* bestG(A, alts, parts, exsDir);
  if (alt) return { path: alt, how: 'index (stem, other extension)' };
  return null;
}

/** realpath of the longest existing prefix of `p`, plus the rest (so a not-yet-created --out still compares right). */
function* realishG(A, p) {
  const cwd = envOf(A).cwd || '/';
  let head = P.resolveFrom(cwd, p);
  const tail = [];
  for (;;) {
    try {
      return P.join(yield A.realpath(head), ...tail);
    } catch {
      const up = P.dirname(head);
      if (up === head) return P.resolveFrom(cwd, p);
      tail.unshift(P.basename(head));
      head = up;
    }
  }
}

/** security S7: --out must not be inside <repo>/app (electron-builder would package personal Apple content). */
function* checkOutDirG(A, out, repoRoot) {
  if (repoRoot === undefined) repoRoot = envOf(A).repoRoot;
  if (!repoRoot) return {}; // no packaged web root to protect (a page that sets none)
  const o = yield* realishG(A, out);
  const repo = yield* realishG(A, repoRoot);
  const inside = (dir) => o === dir || o.startsWith(dir + P.sep);
  if (inside(P.join(repo, 'app'))) {
    return { error: `--out ${out} is inside the app folder (${P.join(repo, 'app')}), which is packaged into Worship Rig.app. Imported Apple sounds are personal-use only: use the default (${locationsOf(A).out}) or <repo>/user-samples.` };
  }
  if (inside(repo) && !inside(P.join(repo, 'user-samples'))) {
    return { warn: `warning: --out ${out} is inside the repo but not under user-samples/ (the only git-ignored place for imports); do not commit it.` };
  }
  return {};
}

/** `dir` resolves (realpath of its existing prefix) to `root` or inside it (the in-app output folder rule). */
function* insideDirG(A, dir, root) {
  const d = yield* realishG(A, dir);
  const r = yield* realishG(A, root);
  return d === r || d.startsWith(r.endsWith(P.sep) ? r : r + P.sep);
}

/** Parse one .exs into a discover() entry (throws on unreadable / unparseable files). */
function* entryForG(A, exsPath, { maxNotes } = {}) {
  const parsed = parseExs(yield A.read(exsPath));
  const name = P.basename(exsPath).replace(/\.exs$/i, '');
  const plan = planInstrument(parsed, { name, maxNotesPerLayer: maxNotes });
  return { exsPath, name, origin: originOf(exsPath), parsed, plan };
}

/** Find and parse every .exs under the instrument roots. */
function* discoverG(A, roots, { maxNotes } = {}) {
  const found = [];
  const errors = [];
  for (const r of roots) {
    for (const p of yield* walkFilesG(A, r, (n) => n.toLowerCase().endsWith('.exs'))) {
      try {
        found.push(yield* entryForG(A, p, { maxNotes }));
      } catch (e) {
        errors.push({ exsPath: p, error: e instanceof ExsFormatError ? e.message : `${e.name}: ${e.message}` });
      }
    }
  }
  found.sort((a, b) => a.name.localeCompare(b.name) || a.origin.localeCompare(b.origin));
  return { found, errors };
}

/** Resolve every sample the plan needs. Returns Map(sampleIndex → {path,how}|null). */
function* resolvePlanG(A, entry, index, roots) {
  const res = new Map();
  for (const L of entry.plan.layers) {
    for (const p of L.picks) {
      const si = p.zone.sampleIndex;
      if (!res.has(si)) res.set(si, yield* resolveSampleG(A, entry.parsed.samples[si], entry.exsPath, index, { roots }));
    }
  }
  return res;
}

function* presentG(A, roots) {
  const out = [];
  for (const r of roots) if (yield* existsG(A, r)) out.push(r);
  return out;
}

/** In-app encoder choice: ffmpeg → mp3; else native → m4a; else afconvert → m4a (the adapter's `encoders()`). */
function* appEncoderG(A) {
  const e = (yield A.encoders()) || {};
  const ffmpeg = !!e.ffmpeg;
  const afconvert = !!e.afconvert;
  const native = !!e.native;
  const enc = chooseEncoder({ encoder: 'auto' }, { ffmpeg, afconvert, native });
  return { ...enc, ffmpeg, afconvert, ...(native ? { native } : {}), ffmpegPath: e.ffmpegPath ?? null };
}

/**
 * Scan the library for the Settings › My Samples importer: every .exs under the instrument roots, deduped by id (the
 * copy with the most samples found wins, as the CLI's import does), with sample counts, the audio's size on disk, the
 * estimated converted size (after the same 120 MB thinning the import applies) and whether it is already installed.
 */
function* scanLibraryG(A, o) {
  const log = o.log || (() => {});
  const { instRoots, sampleRoots } = libraryRoots(o.roots, envOf(A));
  const enc = yield* appEncoderG(A);
  const sizes = enc.error ? { encoder: null, format: 'mp3', bitrate: 160000, rate: 48000 } : enc; // estimates only
  const st = { ...sizes, maxSeconds: 'auto', maxMb: o.maxMb ?? APP_LIMITS.maxMbPerInstrument };
  const roots = [];
  for (const p of [...new Set([...instRoots, ...sampleRoots])]) roots.push({ path: p, exists: yield* existsG(A, p) });
  const present = yield* presentG(A, instRoots);
  const base = { roots, encoder: publicEncoder(enc), out: o.out, instruments: [], parseErrors: 0, truncated: false };
  if (!present.length) return base;
  const { found, errors } = yield* discoverG(A, present);
  const indexRoots = yield* presentG(A, sampleRoots);
  const cache = o.cache || locationsOf(A).cache;
  let { index, rebuilt } = yield* loadOrBuildIndexG(A, indexRoots, cache, { rebuild: !!o.reindex, log });
  const allowed = [...new Set([...sampleRoots, ...instRoots])];
  function* withRes() {
    for (const e of found) {
      e.resolved = yield* resolvePlanG(A, e, index, allowed);
      const c = counts(e.resolved);
      e.resolvedCount = c.ok;
      e.neededCount = c.total;
    }
  }
  yield* withRes();
  if (!rebuilt && found.some((e) => e.resolvedCount < e.neededCount)) {
    ({ index, rebuilt } = yield* loadOrBuildIndexG(A, indexRoots, cache, { rebuild: true, log }));
    yield* withRes();
  }
  const entries = dedupe(found);
  const listed = entries.slice(0, APP_LIMITS.maxListed);
  yield* assignIdsG(A, listed, o.out); // EXSID: the ids an import of the whole list would use
  const list = [];
  for (const e of listed) {
    fitToBudget(e, st, () => {});
    e.resolved = yield* resolvePlanG(A, e, index, allowed);
    const srcFiles = new Set([...e.resolved.values()].filter(Boolean).map((v) => v.path));
    let sourceBytes = 0;
    for (const f of srcFiles) sourceBytes += yield* fileSizeG(A, f);
    const notes = e.plan.layers.reduce((n, L) => n + L.picks.length, 0);
    list.push({
      exsPath: e.exsPath,
      name: e.name,
      id: e.id,
      origin: e.origin,
      category: e.plan.category,
      source: sourceLabel(e.exsPath, e.origin),
      zones: e.parsed.zones.length,
      layers: e.plan.layers.length,
      notes,
      found: e.resolvedCount,
      needed: e.neededCount,
      sourceBytes,
      estBytes: notes ? estimateBytes(e.plan.layers, e.parsed.samples, st.format, estOpts(st)) : 0,
      consolidated: e.parsed.samples.length === 1 && e.parsed.zones.length > 1,
      installed: yield* existsG(A, P.join(o.out, e.id, 'manifest.json')), // EXSID: only this instrument's own pack
    });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  return { ...base, instruments: list, parseErrors: errors.length, truncated: entries.length > APP_LIMITS.maxListed };
}

// ---------------------------------------------------------------- conversion + install (async)

/**
 * Run async jobs with at most `n` in flight. `signal` stops handing out new ones; with a signal every job is followed
 * by `tick()` (a macrotask turn: Node's setImmediate), because the afconvert path is synchronous (spawnSync) and would
 * otherwise never let the worker read its "cancel" message until the whole instrument was done.
 */
export async function pool(items, n, fn, { signal, tick } = {}) {
  const turn = tick || (() => new Promise((r) => setTimeout(r, 0)));
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (i < items.length && !signal?.aborted) {
      const k = i++;
      await fn(items[k], k);
      if (signal) await turn();
    }
  });
  await Promise.all(workers);
}

const go = (g) => runAsync(g);

/** One conversion through the adapter. `job` is plain data (the convert job runner's input, see the docs). */
function convert(A, encoder, src, dst, o, tmpDir, cache) {
  const { signal, ...rest } = o;
  return A.convert({ encoder, src, dst, ...rest }, { tmpDir, cache, signal });
}

/**
 * Once per run: convert the first resolvable file in the chosen format. If the encoder can't write it (no libmp3lame
 * in this ffmpeg build, no AAC encoder in afconvert…), fall back along FALLBACKS for the whole run.
 */
async function probeFormat(A, entry, o, st, log) {
  if (st.probed) return;
  const p = entry.plan.layers.flatMap((L) => L.picks).find((x) => entry.resolved.get(x.zone.sampleIndex));
  if (!p) return;
  st.probed = true;
  const pid = envOf(A).pid ?? 0;
  const smp = entry.parsed.samples[p.zone.sampleIndex];
  const seg = planSegments(zoneSlice(p.zone, smp), smp.length || 0, Math.round(2 * (smp.sampleRate || 44100)));
  const src = entry.resolved.get(p.zone.sampleIndex).path;
  const chain = FALLBACKS[st.encoder] || [st.format];
  await A.mkdir(o.out);
  let first = null;
  for (const fmt of chain.slice(Math.max(0, chain.indexOf(st.format)))) {
    const tmp = P.join(o.out, `.probe-${pid}.${fmt}`);
    const r = await convert(A, st.encoder, src, tmp, { format: fmt, bitrate: fmt === st.format ? st.bitrate : undefined, rate: st.rate, segments: seg.segments, highpassHz: HPF_HZ, signal: o.signal }, o.out, new Map());
    for (const f of await A.list(o.out)) {
      if (f.name.startsWith(`.probe-${pid}`) || /^(whole|cut)-/.test(f.name)) await A.remove(P.join(o.out, f.name));
    }
    if (o.signal?.aborted) {
      st.probed = false; // a cancelled probe proves nothing about the encoder
      return;
    }
    if (r.ok) {
      if (fmt !== st.format) {
        log(`  ${st.format.toUpperCase()} encoding failed (${first}); falling back to ${fmt === 'wav' ? '16-bit WAV' : fmt} for this run`);
        st.format = fmt;
        if (fmt !== 'mp3') st.bitrate = fmt === 'm4a' ? 192000 : st.bitrate;
      }
      return;
    }
    first ??= r.msg;
  }
}

/**
 * The conversion jobs of one instrument: one per distinct zone slice + level. Levels (group + zone volume) are baked
 * in relative to the loudest zone kept, so nothing is boosted, minus LOSSY_HEADROOM_DB for mp3/m4a. Pure: exported so
 * a test (and the native page) can see the plan without converting anything.
 * @returns {{ jobs: object[], byKey: Map<string, object>, keyOf: (pick: object) => string }}
 */
export function planJobs(entry, st) {
  const { plan, parsed } = entry;
  const res = entry.resolved;
  const jobs = [];
  const byKey = new Map();
  const ref = Math.max(...plan.layers.flatMap((L) => L.picks.map((p) => p.zone.gainDb || 0)));
  const gainOf = (z) => Math.round(((st.keepLevels === false ? 0 : (z.gainDb || 0) - ref) - headroomDb(st)) * 10) / 10;
  const keyOf = (p) => `${sourceKey(p.zone, parsed.samples[p.zone.sampleIndex])}|${gainOf(p.zone)}`;
  for (const L of plan.layers) {
    for (const p of L.picks) {
      const smp = parsed.samples[p.zone.sampleIndex];
      const k = keyOf(p);
      if (byKey.has(k)) continue;
      const maxSec = st.maxSeconds === 'auto' ? autoMaxSeconds(p.midi) : st.maxSeconds || 0;
      const rate = smp.sampleRate || 44100;
      const seg = planSegments(zoneSlice(p.zone, smp), smp.length || 0, maxSec ? Math.round(maxSec * rate) : 0);
      const hash = sha1Hex(`${settingsKey(st)}|${k}|${maxSec}`).slice(0, 16);
      const job = { k, p, smp, seg, rate, hash, gainDb: gainOf(p.zone), src: res.get(p.zone.sampleIndex)?.path || null };
      byKey.set(k, job);
      jobs.push(job);
    }
  }
  return { jobs, byKey, keyOf };
}

/**
 * Convert (resumably) and install one instrument. Converted files live in <out>/.<id>.importing/_src/<hash>.<ext>
 * until the instrument is complete, so a run that stops (--batch, a timeout, Ctrl-C) continues where it left off.
 * `o.signal` (AbortSignal) stops the run — no new conversions start, running ones are killed by the job runner, the
 * work folder is removed and the result is {ok:false, cancelled:true}; `o.onFile(done, total)` reports each
 * conversion, `o.onStart(total)` the number about to be converted and `o.onEnd()` the end of the conversions.
 * @returns {Promise<{ ok:boolean, incomplete?:boolean, cancelled?:boolean, reason?:string, dir?:string,
 *   manifest?:object, missing?:number, failures?:string[] }>}
 */
export async function importOne(A, entry, o, st, log) {
  const { plan, parsed, exsPath } = entry;
  const res = entry.resolved;
  const pid = envOf(A).pid ?? 0;
  const exists = (p) => go(existsG(A, p));
  const missing = [...res.values()].filter((v) => !v).length;
  const id = o.id || entry.id || plan.id; // EXSID: entry.id from assignIds (a free folder or this instrument's own)
  const finalDir = P.join(o.out, id);
  const displayPlan = { ...plan, id, name: o.name || plan.name };
  if (!o.dry) await probeFormat(A, entry, o, st, log);
  const { jobs, byKey, keyOf } = planJobs(entry, st);
  if (o.dry) {
    log(`\n[dry] ${entry.name} (${entry.origin}) → ${finalDir}`);
    for (const L of plan.layers) {
      const have = L.picks.filter((p) => res.get(p.zone.sampleIndex));
      log(`  layer vel ${L.vel[0]}-${L.vel[1]}: ${have.length}/${L.picks.length} notes  ${have.map((p) => p.note).join(' ')}`);
    }
    log(`  ${jobs.length} file(s), release τ ${plan.release}s, category ${plan.category}, ~${mb(estimateBytes(plan.layers, parsed.samples, st.format, estOpts(st)))} as ${st.format}${missing ? `, ${missing} sample file(s) not found` : ''}`);
    for (const w of new Set(plan.warnings)) log(`  note: ${w}`);
    return { ok: true, dry: true };
  }
  const work = P.join(o.out, `.${id}.importing`);
  const cancelled = async () => {
    await A.remove(work);
    log(`  stopped: ${entry.name} was not imported`);
    return { ok: false, cancelled: true, reason: 'cancelled' };
  };
  if (o.signal?.aborted) return cancelled();
  await A.mkdir(o.out);
  const srcDir = P.join(work, '_src');
  const stamp = P.join(work, 'settings.json');
  let prevSettings = null;
  try {
    prevSettings = text(await A.read(stamp));
  } catch {
    /* fresh */
  }
  if (prevSettings !== settingsKey(st)) await A.remove(work);
  await A.mkdir(srcDir);
  await A.write(stamp, settingsKey(st));
  const outOf = (j) => P.join(srcDir, `${j.hash}.${st.format}`);
  const todo = [];
  for (const j of jobs) if (j.src && !(await exists(outOf(j)))) todo.push(j);
  const resumed = jobs.filter((j) => j.src).length - todo.length;
  if (st.encoder === 'afconvert') todo.sort((a, b) => (a.src < b.src ? -1 : a.src > b.src ? 1 : 0)); // one cached source at a time
  const now = st.batch ? todo.slice(0, st.batch) : todo;
  log(`\n${entry.name} (${entry.origin}) → ${finalDir}: ${jobs.length} file(s)${resumed ? `, ${resumed} already converted` : ''}, converting ${now.length} with ${st.encoder}${parallel(st.encoder) ? ` ×${st.jobs}` : ''}`);
  if (o.onStart) o.onStart(now.length);
  const failures = [];
  const cache = new Map();
  let n = 0;
  const t0 = Date.now();
  await pool(now, parallel(st.encoder) ? st.jobs : 1, async (j) => {
    const truncated = j.seg.truncated;
    const totalSec = j.seg.frames != null ? j.seg.frames / j.rate : 0;
    const r = await convert(A, st.encoder, j.src, outOf(j), { format: st.format, bitrate: st.bitrate, rate: st.rate, segments: j.seg.segments, gainDb: j.gainDb, fadeOutSec: truncated ? 0.25 : 0, totalSec, highpassHz: HPF_HZ, signal: o.signal }, work, cache);
    if (o.signal?.aborted) return;
    if (!r.ok) failures.push(`${P.basename(j.src)} [${j.k}]: ${r.msg}`);
    n++;
    if (o.onFile) o.onFile(n, now.length);
  }, { signal: o.signal, tick: A.tick });
  if (o.onEnd) o.onEnd();
  if (o.signal?.aborted) return cancelled();
  for (const f of await A.list(work)) if (/^(whole|cut)-/.test(f.name)) await A.remove(P.join(work, f.name));
  const done = new Set();
  for (const j of jobs) if (j.src && (await exists(outOf(j)))) done.add(j);
  const left = jobs.filter((j) => j.src && !done.has(j)).length;
  if (left && st.batch && todo.length > now.length) {
    log(`  converted ${now.length - failures.length} in ${((Date.now() - t0) / 1000).toFixed(1)} s; ${left} file(s) left — run the same command again to continue`);
    for (const f of failures.slice(0, 5)) log(`    failed: ${f}`);
    return { ok: true, incomplete: true, left };
  }
  // Install: hard-link each converted file to <layer.dir>/<note>.<ext>.
  const stage = P.join(work, 'stage');
  await A.remove(stage);
  await A.mkdir(stage);
  const writtenLayers = [];
  const converted = done.size;
  for (const L of plan.layers) {
    const dir = P.join(stage, L.dir);
    const notes = [];
    for (const p of L.picks) {
      const j = byKey.get(keyOf(p));
      if (!j?.src || !done.has(j)) continue;
      await A.mkdir(dir);
      await A.link(outOf(j), P.join(dir, `${p.note}.${st.format}`));
      notes.push(p.note);
    }
    writtenLayers.push({ vel: L.vel, dir: L.dir, notes });
  }
  const inst = manifestEntry(displayPlan, { ext: st.format, origin: entry.origin, source: sourceLabel(exsPath, entry.origin), writtenLayers });
  if (!inst.layers.length) {
    await A.remove(work);
    log(`  FAILED: no sample could be ${missing === res.size ? 'found' : 'converted'} (${missing} missing, ${failures.length} failed)`);
    for (const f of failures.slice(0, 5)) log(`    ${f}`);
    return { ok: false, reason: missing === res.size ? 'no-samples' : 'convert-failed', missing, failures };
  }
  // Same top-level shape as app/samples/manifest.json: { instruments: [...] }.
  const manifest = { instruments: [inst] };
  await A.write(P.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const old = P.join(o.out, `.${id}.old-${pid}`);
  if (await exists(finalDir)) await A.rename(finalDir, old);
  await A.rename(stage, finalDir);
  await A.remove(old);
  await A.remove(work);
  const made = inst.layers.reduce((s, L) => s + L.notes.length, 0);
  log(`  ok: ${inst.layers.length} layer(s) × ${inst.layers.map((L) => L.notes.length).join('/')} notes = ${made} note file(s) from ${converted} converted audio file(s), ${st.format}${missing ? `; ${missing} sample(s) not found` : ''}${failures.length ? `; ${failures.length} conversion(s) failed` : ''}`);
  for (const f of failures.slice(0, 5)) log(`    failed: ${f}`);
  for (const w of new Set(plan.warnings)) log(`  note: ${w}`);
  return { ok: true, dir: finalDir, manifest, missing, failures };
}

/**
 * Import instruments chosen in the app. Every `exsPaths` entry must resolve inside the instrument roots and end in
 * .exs; `out` must pass checkOutDir and, when `allowedOut` is given, lie inside one of those folders (the My Samples
 * scan roots). Limits: APP_LIMITS.maxPerImport instruments, maxTotalMb estimated, and the free space on `out`'s
 * volume (`o.freeBytes` overrides the adapter's). Instruments run one after another; `onProgress(ev)` hears
 *   {event:'start', items:[{exsPath,name,id}]}, {event:'instrument', index, files},
 *   {event:'file', index, done, files}, {event:'instrumentDone', index, ok, cancelled?, reason?, message?, notes?,
 *   layers?, missing?}
 * and `signal` stops the run (the current instrument is discarded, finished ones stay installed).
 * @returns {Promise<{ ok:boolean, error?:string, cancelled?:boolean, results:object[] }>}
 */
export async function importInstruments(A, o) {
  const log = o.log || (() => {});
  const emit = o.onProgress || (() => {});
  const env = envOf(A);
  const { instRoots, sampleRoots } = libraryRoots(o.roots, env);
  const refuse = (error, extra) => ({ ok: false, error, results: [], ...extra });
  const paths = Array.isArray(o.exsPaths) ? [...new Set(o.exsPaths.map(String))] : [];
  if (!paths.length) return refuse('nothing-selected');
  if (paths.length > APP_LIMITS.maxPerImport) return refuse('too-many');
  const present = await go(presentG(A, instRoots));
  // S7-style: realpath inside a library root, so neither '..' nor a symlink can reach another file
  for (const p of paths) {
    if (!/\.exs$/i.test(p) || !P.isAbsolute(p) || !(await go(underRootsG(A, p, present)))) return refuse('bad-path');
  }
  if (!o.out || !P.isAbsolute(o.out) || (await go(checkOutDirG(A, o.out))).error) return refuse('bad-out');
  // n6a-skeptic F3: the adapter gets normalized paths only (a trailing '/' or './' passed every check above, then a
  // scoped adapter refused each write); node:fs and every 1.x path.join saw the same folder either way
  const outDir = P.resolveFrom('/', o.out);
  if (Array.isArray(o.allowedOut)) {
    let ok = false;
    for (const r of o.allowedOut) if (!ok && (await go(insideDirG(A, outDir, r)))) ok = true;
    if (!ok) return refuse('bad-out');
  }
  const enc = await go(appEncoderG(A));
  if (enc.error) return refuse('no-encoder');
  const st = {
    ...enc, maxSeconds: 'auto', maxMb: o.maxMb ?? APP_LIMITS.maxMbPerInstrument, jobs: o.jobs || defaultJobs(env.cpus),
    batch: 0, keepLevels: true,
  };
  const entries = [];
  for (const p of paths) {
    try {
      entries.push(await go(entryForG(A, p)));
    } catch (e) {
      log(`  ${p}: ${e.message}`);
      return refuse('unreadable');
    }
  }
  const indexRoots = await go(presentG(A, sampleRoots));
  const { index } = await go(loadOrBuildIndexG(A, indexRoots, o.cache, { log }));
  const allowed = [...new Set([...sampleRoots, ...instRoots])];
  for (const e of entries) {
    fitToBudget(e, st, log);
    e.resolved = await go(resolvePlanG(A, e, index, allowed));
    const c = counts(e.resolved);
    e.resolvedCount = c.ok;
    e.neededCount = c.total;
  }
  const chosen = dedupe(entries);
  await go(assignIdsG(A, chosen, outDir));
  const total = chosen.reduce((s, e) => s + estimateBytes(e.plan.layers, e.parsed.samples, st.format, estOpts(st)), 0);
  if (total > APP_LIMITS.maxTotalMb * 1048576) return refuse('too-big', { estBytes: total });
  const free = o.freeBytes !== undefined ? o.freeBytes : await A.freeBytes(outDir);
  if (free != null && total + APP_LIMITS.spareMb * 1048576 > free) {
    return refuse('no-space', { estBytes: total, freeBytes: free });
  }
  emit({ event: 'start', items: chosen.map((e) => ({ exsPath: e.exsPath, name: e.name, id: e.id })) });
  const results = [];
  for (let i = 0; i < chosen.length; i++) {
    const e = chosen[i];
    if (o.signal?.aborted) {
      results.push({ exsPath: e.exsPath, name: e.name, id: e.id, ok: false, cancelled: true });
      emit({ event: 'instrumentDone', index: i, ok: false, cancelled: true });
      continue;
    }
    emit({ event: 'instrument', index: i, files: 0 });
    let r;
    try {
      r = await importOne(A, e, {
        out: outDir,
        signal: o.signal,
        onStart: (files) => emit({ event: 'instrument', index: i, files }),
        onFile: (done, files) => emit({ event: 'file', index: i, done, files }),
      }, st, log);
    } catch (x) {
      log(`  ${e.name}: ${x.stack || x.message}`);
      r = { ok: false, reason: 'error', message: x.message };
    }
    const inst = r.manifest?.instruments?.[0];
    const out = {
      exsPath: e.exsPath, name: e.name, id: e.id, ok: !!r.ok, cancelled: !!r.cancelled, reason: r.reason,
      missing: r.missing || 0, failed: r.failures ? r.failures.length : 0,
      notes: inst ? inst.layers.reduce((s, L) => s + L.notes.length, 0) : 0, layers: inst ? inst.layers.length : 0,
      message: r.message || (r.failures && r.failures[0]) || undefined,
    };
    results.push(out);
    emit({ event: 'instrumentDone', index: i, ...out });
  }
  return { ok: true, cancelled: !!o.signal?.aborted, results, format: st.format, encoder: st.encoder };
}

// ---------------------------------------------------------------- the bound API

/**
 * The importer over one adapter. With `adapter.sync` the scan-side operations return plain values (importer.mjs's
 * 1.x API); otherwise every operation returns a Promise. importOne / importInstruments always return Promises.
 * @param {object} A  the adapter (docs/garageband-import.md "Importer core (N6a)")
 */
export function createImporterCore(A) {
  const drive = A.sync ? runSync : runAsync;
  const op = (g) => (...a) => drive(g(A, ...a));
  return {
    adapter: A,
    locations: () => locationsOf(A),
    libraryRoots: (roots) => libraryRoots(roots, envOf(A)),
    defaultJobs: (cpus = envOf(A).cpus) => defaultJobs(cpus),
    walkFiles: op(walkFilesG),
    buildIndex: op(buildIndexG),
    loadOrBuildIndex: op(loadOrBuildIndexG),
    underRoots: op(underRootsG),
    resolveSample: op(resolveSampleG),
    checkOutDir: op(checkOutDirG),
    insideDir: op(insideDirG),
    entryFor: op(entryForG),
    assignIds: op(assignIdsG),
    folderState: op(folderStateG),
    discover: op(discoverG),
    resolvePlan: op(resolvePlanG),
    appEncoder: op(appEncoderG),
    scanLibrary: op(scanLibraryG),
    importOne: (entry, o, st, log) => importOne(A, entry, o, st, log),
    importInstruments: (o) => importInstruments(A, o),
  };
}

// ---------------------------------------------------------------- scope guard (tests; the native page)

/** The adapter methods, by the scope rule each one obeys (docs/garageband-import.md "Importer core (N6a)"). */
export const ADAPTER_METHODS = Object.freeze({
  read: ['list', 'stat', 'read'],
  resolve: ['realpath'],
  write: ['mkdir', 'write', 'rename', 'remove', 'link'],
  info: ['freeBytes', 'encoders'],
  run: ['convert'],
});

const under = (p, root) => p === root || p.startsWith(root.endsWith('/') ? root : `${root}/`);
const isAncestor = (p, of) => p === '/' || under(of, p);
const clean = (p) => typeof p === 'string' && P.isAbsolute(p) && P.normalize(p) === p && (p === '/' || !p.endsWith('/'));

/**
 * Wrap an adapter so every call outside the importer's scope fails with `{code:'ESCOPE'}` (and is recorded in
 * `violations`): reads (list/stat/read) under `readRoots`, the output home or the cache file; realpath also on an
 * ancestor of the output home or of `repoRoot` (the checkOutDir walk-up); writes (mkdir/write/rename/remove/link)
 * under the output home only, plus write + mkdir of the cache file and its folder; convert reads `src` under
 * `readRoots` and writes `dst` / `tmpDir` under the output home. Paths must be absolute and normalized (no '.', '..'
 * or '//'): lexical checks, as the Swift primitives do; symlinks are followed by the underlying adapter (1.x parity).
 * @param {object} A
 * @param {{ readRoots: string[], outHome: string, cache?: string, repoRoot?: string }} scope
 */
export function scopedAdapter(A, scope) {
  const violations = [];
  const cache = scope.cache || null;
  const readOk = (p) => clean(p) && (scope.readRoots.some((r) => under(p, r)) || under(p, scope.outHome) || p === cache);
  const writeOk = (p) => clean(p) && (under(p, scope.outHome) || p === cache);
  const mkdirOk = (p) => writeOk(p) || (cache && p === P.dirname(cache));
  const realOk = (p) => readOk(p) || (clean(p) && (isAncestor(p, scope.outHome) || (scope.repoRoot && (under(p, scope.repoRoot) || isAncestor(p, scope.repoRoot)))));
  const deny = (m, args) => {
    violations.push({ method: m, args });
    const e = new Error(`${m}: outside the importer scope: ${args.join(', ')}`);
    e.code = 'ESCOPE';
    if (A.sync) throw e;
    return Promise.reject(e); // an async adapter fails the way its own methods do
  };
  const W = { ...A, violations };
  const guard = (m, ok) => {
    W[m] = (...args) => (ok(...args) ? A[m](...args) : deny(m, args.map(String)));
  };
  for (const m of ADAPTER_METHODS.read) guard(m, readOk);
  guard('realpath', realOk);
  guard('mkdir', mkdirOk);
  guard('write', writeOk);
  guard('remove', writeOk);
  guard('rename', (a, b) => writeOk(a) && writeOk(b));
  guard('link', (a, b) => writeOk(a) && writeOk(b));
  guard('freeBytes', (p) => clean(p) && (under(p, scope.outHome) || isAncestor(p, scope.outHome)));
  W.convert = (job, ctx) => (readOk(job.src) && writeOk(job.dst) && writeOk(ctx.tmpDir)
    ? A.convert(job, ctx)
    : deny('convert', [job.src, job.dst, ctx.tmpDir]));
  return W;
}
