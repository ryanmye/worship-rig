// Lane N6b: the JS mirror of RigImporterScope (native/apple/Sources/Shared/RigImporter.swift), the scope rules of the
// Swift primitives behind the native importer page. Two parts, as in Swift:
//   - `classify(scope, op, a, b)`: the LEXICAL decision for one primitive call. Shared vectors
//     (tools/exs/scope-vectors.json) pin it; scope.test.mjs replays them here and the Mac self-test step
//     `importer-scope` replays the same file against the Swift function.
//   - `fsPrimitives(scope)`: the primitives over node:fs with the realpath / O_NOFOLLOW rules on top (writes, rename,
//     link and remove: the parent's realpath inside the realpath of the home, the last component never followed;
//     reads inside the home likewise), as the fake Swift bridge of the Chromium tests (exs-host.test.mjs).
// Test-only: nothing in the app loads this file.
import fs from 'node:fs';
import path from 'node:path';

/** Audio extensions the converter opens (tools/exs/core.mjs AUDIO_EXT). */
export const AUDIO_EXT = ['.wav', '.wave', '.aif', '.aiff', '.aifc', '.caf', '.m4a', '.mp3', '.sd2'];
/** RigImporterScope.maxPathBytes: macOS PATH_MAX (1024) less the terminating NUL. */
export const MAX_PATH_BYTES = 1023;
/** RigImporterScope.maxReadBytes: the largest file `read` returns (an .exs, the index cache, a small JSON). */
export const MAX_READ_BYTES = 32 * 1024 * 1024;
/** RigImporterScope.maxHomeJsonBytes: the home's two JSON reads (n6b-skeptic S1). */
export const MAX_HOME_JSON_BYTES = 4 * 1024 * 1024;

/**
 * An absolute, normalized path: '/' or '/a/b' with no '.', '..' or empty component, no trailing '/', no NUL, at most
 * MAX_PATH_BYTES UTF-8 bytes. @returns {null|'ESCOPE'|'ENAMETOOLONG'} null when clean
 */
export function lexical(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) return 'ESCOPE';
  if (Buffer.byteLength(p, 'utf8') > MAX_PATH_BYTES) return 'ENAMETOOLONG';
  if (p === '/') return null;
  if (p.endsWith('/')) return 'ESCOPE';
  for (const c of p.slice(1).split('/')) if (c === '' || c === '.' || c === '..') return 'ESCOPE';
  return null;
}

const under = (p, root) => p === root || p.startsWith(`${root}/`);
const inside = (p, root) => p !== root && p.startsWith(`${root}/`);
const ancestorOf = (p, of) => p === '/' || inside(of, p);
const ext = (p) => {
  const b = p.slice(p.lastIndexOf('/') + 1);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i).toLowerCase() : '';
};
const parent = (p) => (p.lastIndexOf('/') <= 0 ? '/' : p.slice(0, p.lastIndexOf('/')));

/**
 * The lexical decision. `ok` with `kind`: 'lib' (follows symlinks, as 1.x), 'home' (the realpath / O_NOFOLLOW rules
 * apply), 'cache' (the one index-cache file: its folder's realpath must be the cache folder's, last component not
 * followed), 'meta' (realpath / freeBytes: no bytes, nothing written).
 * @param {{readRoots:string[], home:string, cache:string, repoRoot?:string|null}} s
 * @param {string} op  list | stat | read | realpath | mkdir | write | remove | rename | link | freeBytes | convert
 * @param {string} a  the path (convert: job.src)
 * @param {string} [b]  rename / link: the target; convert: job.dst
 * @param {string} [c]  convert: ctx.tmpDir
 * @returns {{ok:true, kind:string}|{ok:false, code:string}}
 */
export function classify(s, op, a, b, c) {
  const two = op === 'rename' || op === 'link' || op === 'convert';
  const paths = [a, ...(two ? [b] : []), ...(op === 'convert' ? [c] : [])];
  const bad = paths.map(lexical).find(Boolean);
  if (bad) return { ok: false, code: bad };
  const no = { ok: false, code: 'ESCOPE' };
  const inRoots = (p) => s.readRoots.some((r) => under(p, r));
  const readable = (p) => inRoots(p) || under(p, s.home) || p === s.cache;
  const homeFile = (p) => inside(p, s.home);
  switch (op) {
    case 'list':
    case 'stat':
      if (!readable(a)) return no;
      return { ok: true, kind: inRoots(a) ? 'lib' : a === s.cache ? 'cache' : 'home' };
    case 'read': {
      if (a === s.cache) return { ok: true, kind: 'cache' };
      if (inRoots(a) && ext(a) === '.exs') return { ok: true, kind: 'lib' };
      // <home>/.<id>.importing/settings.json (a resumable work folder) and <home>/<id>/manifest.json (EXSID's
      // folderState: whose pack is in a folder)
      if (inside(a, s.home)) {
        const rest = a.slice(s.home.length + 1).split('/');
        const work = rest[0].startsWith('.') && rest[0].endsWith('.importing') && rest[0].length >= 12;
        if (rest.length === 2 && rest[1] === 'settings.json' && work) {
          return { ok: true, kind: 'home' };
        }
        if (rest.length === 2 && rest[1] === 'manifest.json' && !rest[0].startsWith('.')) {
          return { ok: true, kind: 'home' };
        }
      }
      return no;
    }
    case 'realpath':
      if (readable(a) || ancestorOf(a, s.home)) return { ok: true, kind: 'meta' };
      if (s.repoRoot && (under(a, s.repoRoot) || ancestorOf(a, s.repoRoot))) return { ok: true, kind: 'meta' };
      return no;
    case 'mkdir':
      if (under(a, s.home)) return { ok: true, kind: 'home' };
      if (a === parent(s.cache)) return { ok: true, kind: 'cache' };
      return no;
    case 'write':
      if (a === s.cache) return { ok: true, kind: 'cache' };
      return homeFile(a) ? { ok: true, kind: 'home' } : no;
    case 'remove':
      return homeFile(a) ? { ok: true, kind: 'home' } : no;
    case 'rename':
    case 'link':
      return homeFile(a) && homeFile(b) ? { ok: true, kind: 'home' } : no;
    case 'freeBytes':
      return under(a, s.home) || ancestorOf(a, s.home) ? { ok: true, kind: 'meta' } : no;
    case 'convert':
      if (!inRoots(a) || !AUDIO_EXT.includes(ext(a))) return no;
      return homeFile(b) && under(c, s.home) ? { ok: true, kind: 'home' } : no;
    default:
      return no;
  }
}

/**
 * The importer's library roots from RIG_GB_LIBRARY (':'-separated; relative entries against '/', the app's working
 * folder; '.', '..', repeated and trailing '/' collapsed) or, when it is empty, the Apple defaults for `home`
 * (core.mjs defaultLocations: instrument roots then sample roots, each once). '/' is never a root.
 * @param {string} env @param {string} home @returns {string[]}
 */
export function libraryRootsFor(env, home) {
  const parts = String(env || '').split(':').map((x) => x.trim()).filter(Boolean);
  const norm = (p) => {
    const out = [];
    for (const c of (p.startsWith('/') ? p : `/${p}`).split('/')) {
      if (c === '' || c === '.') continue;
      if (c === '..') out.pop();
      else out.push(c);
    }
    return `/${out.join('/')}`;
  };
  const list = parts.length ? parts.map(norm) : [
    '/Library/Application Support/GarageBand/Instrument Library',
    '/Library/Application Support/Logic/Sampler Instruments',
    `${norm(home)}/Music/Audio Music Apps/Sampler Instruments`,
    '/Library/Application Support/Logic/EXS Factory Samples',
    `${norm(home)}/Music/Audio Music Apps/Samples`,
  ];
  return [...new Set(list)].filter((r) => r !== '/');
}

const err = (code, message) => Object.assign(new Error(message || code), { code });

/**
 * The primitives over node:fs, with the lexical rule and then the realpath rules (as RigImporterFS in Swift).
 * Every call returns a value or throws an Error with a Node `code` (ESCOPE for the scope). `violations` records
 * every refusal (op, paths, code).
 * @param {{readRoots:string[], home:string, cache:string, repoRoot?:string|null}} s
 */
export function fsPrimitives(s) {
  const violations = [];
  const refuse = (op, args, code) => {
    violations.push({ op, args, code });
    throw err(code, `${op}: outside the importer scope: ${args.join(', ')}`);
  };
  const check = (op, ...args) => {
    const r = classify(s, op, ...args);
    if (!r.ok) refuse(op, args, r.code);
    return r.kind;
  };
  const realHome = () => fs.realpathSync(s.home);
  /** The realpath of `p`'s folder is the home's realpath or inside it (the home must exist). */
  const parentInHome = (op, p) => {
    let rp;
    let rh;
    try {
      rh = realHome();
      rp = fs.realpathSync(path.dirname(p));
    } catch (e) {
      throw err(e.code || 'ENOENT', e.message);
    }
    if (!(rp === rh || rp.startsWith(`${rh}/`))) refuse(op, [p], 'ESCOPE');
  };
  const parentIsCacheDir = (op, p) => {
    let rp;
    try {
      rp = fs.realpathSync(path.dirname(p));
    } catch (e) {
      throw err(e.code || 'ENOENT', e.message);
    }
    if (rp !== fs.realpathSync(path.dirname(s.cache))) refuse(op, [p], 'ESCOPE');
  };
  const typeOf = (d) => (d.isSymbolicLink() ? 'symlink' : d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other');
  const nofollowRead = (p, cap = MAX_READ_BYTES) => {
    const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw err('EISDIR', `read: ${p} is not a file`);
      if (st.size > cap) throw err('EFBIG', `read: ${p} is over ${cap} bytes`);
      return fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };
  /** n6b-skeptic S1: the home's reads return JSON only (no audio laundered through convert + link / rename). */
  const jsonOnly = (p, bytes) => {
    try {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw err('EINVAL', `read: ${p} is not JSON`);
    }
    return bytes;
  };
  /** rm -rf that never follows a link (lstat; a link is unlinked, never descended). */
  const removeTree = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      for (const n of fs.readdirSync(p)) removeTree(path.join(p, n));
      fs.rmdirSync(p);
    } else fs.unlinkSync(p);
  };
  const mkdirHome = (p) => {
    // the home itself (and its missing ancestors) first, then each component below it, checked as it is made
    fs.mkdirSync(s.home, { recursive: true });
    const rh = realHome();
    if (p === s.home) return;
    let cur = s.home;
    for (const c of p.slice(s.home.length + 1).split('/')) {
      cur = `${cur}/${c}`;
      try {
        fs.mkdirSync(cur);
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        const rc = fs.realpathSync(cur);
        if (!(rc === rh || rc.startsWith(`${rh}/`))) refuse('mkdir', [p], 'ESCOPE');
        if (!fs.statSync(cur).isDirectory()) throw err('ENOTDIR', `mkdir: ${cur} is not a folder`);
      }
    }
  };
  return {
    violations,
    list(p) {
      check('list', p);
      return fs.readdirSync(p, { withFileTypes: true }).map((d) => ({ name: d.name, type: typeOf(d) }));
    },
    stat(p) {
      check('stat', p);
      const st = fs.statSync(p);
      return { size: st.size, mtimeMs: st.mtimeMs, isFile: st.isFile(), isDir: st.isDirectory() };
    },
    read(p) {
      const kind = check('read', p);
      if (kind === 'home') {
        parentInHome('read', p);
        return jsonOnly(p, nofollowRead(p, MAX_HOME_JSON_BYTES));
      }
      if (kind === 'cache') {
        parentIsCacheDir('read', p);
        return nofollowRead(p);
      }
      const st = fs.statSync(p);
      if (!st.isFile()) throw err('EISDIR', `read: ${p} is not a file`);
      if (st.size > MAX_READ_BYTES) throw err('EFBIG', `read: ${p} is over ${MAX_READ_BYTES} bytes`);
      return fs.readFileSync(p);
    },
    realpath(p) {
      check('realpath', p);
      return fs.realpathSync(p);
    },
    mkdir(p) {
      const kind = check('mkdir', p);
      if (kind === 'cache') return void fs.mkdirSync(p, { recursive: true });
      mkdirHome(p);
    },
    write(p, data) {
      const kind = check('write', p);
      if (kind === 'cache') parentIsCacheDir('write', p);
      else parentInHome('write', p);
      const C = fs.constants;
      // n6b-skeptic S4: truncate only after the check (a hard link to another file is never written through)
      const fd = fs.openSync(p, C.O_WRONLY | C.O_CREAT | C.O_NOFOLLOW, 0o644);
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink > 1) refuse('write', [p], 'ESCOPE');
        fs.ftruncateSync(fd, 0);
        fs.writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data));
      } finally {
        fs.closeSync(fd);
      }
    },
    remove(p) {
      check('remove', p);
      parentInHome('remove', p);
      removeTree(p);
    },
    rename(a, b) {
      check('rename', a, b);
      parentInHome('rename', a);
      parentInHome('rename', b);
      fs.renameSync(a, b);
    },
    link(a, b) {
      check('link', a, b);
      parentInHome('link', a);
      parentInHome('link', b);
      if (fs.lstatSync(a).isSymbolicLink()) refuse('link', [a, b], 'ESCOPE'); // a hard link of a link: never
      try {
        fs.linkSync(a, b);
      } catch (e) {
        if (e.code === 'EEXIST') throw e;
        fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL);
      }
    },
    freeBytes(p) {
      check('freeBytes', p);
      let d = p;
      while (d !== '/' && !fs.existsSync(d)) d = path.dirname(d);
      try {
        const st = fs.statfsSync(d);
        return st.bavail * st.bsize;
      } catch {
        return null;
      }
    },
    /** The checks of a convert job (the fake converter itself is the caller's). */
    checkConvert(job, tmpDir) {
      check('convert', job.src, job.dst, tmpDir);
      // n6b-skeptic S1: the output is named for its format (_src/<hash>.<format>, .probe-<pid>.<format>)
      if (!String(job.dst).toLowerCase().endsWith(`.${job.format}`)) refuse('convert', [job.dst], 'ESCOPE');
      parentInHome('convert', job.dst);
    },
  };
}
