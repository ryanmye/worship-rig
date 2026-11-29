// N6a test helper: an in-memory, asynchronous adapter for tools/exs/core.mjs (no node:* import, so the browser
// check can load it too). Every method returns a Promise and some of them yield a macrotask first, so the core's
// async driver runs with real interleaving (the native page's Swift bridge answers asynchronously, too). Errors have
// Node's shapes: Error objects with `code` ENOENT / ENOTDIR / EISDIR / EEXIST / ENOTEMPTY / ELOOP.
// The tree: absolute, normalized paths → { type:'dir'|'file'|'symlink', data?, target?, mtimeMs }.

const norm = (p) => {
  const out = [];
  for (const s of String(p).split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return `/${out.join('/')}`;
};
const parentOf = (p) => (p === '/' ? '/' : p.slice(0, p.lastIndexOf('/')) || '/');
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const childOf = (dir, name) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

function err(code, op, p) {
  const e = new Error(`${code}: ${op} '${p}'`);
  e.code = code;
  return e;
}

/**
 * @param {object} [o]
 * @param {object} [o.env]  core env: { home, cwd, pid, cpus, repoRoot }
 * @param {() => object} [o.encoders]  what `encoders()` reports
 * @param {(job:object, ctx:object, fs:object) => Promise<object>} [o.convert]  the job runner (gets this adapter)
 * @param {number|null} [o.freeBytes]
 * @param {number} [o.jitter]  every n-th call waits a macrotask (default 3; 0 = never)
 */
export function memoryAdapter(o = {}) {
  const nodes = new Map([['/', { type: 'dir', mtimeMs: 1 }]]);
  let clock = 1;
  let calls = 0;
  const jitter = o.jitter ?? 3;
  const touch = (dir) => {
    const n = nodes.get(dir);
    if (n) n.mtimeMs = ++clock;
  };
  const wait = async () => {
    calls++;
    if (jitter && calls % jitter === 0) await new Promise((r) => setTimeout(r, 0));
    else await null;
  };

  /** Resolve symlinks in every component (and the last one when `follow`). @returns {string} the real path */
  function real(p, follow = true, depth = 0) {
    if (depth > 40) throw err('ELOOP', 'resolve', p);
    const parts = norm(p).split('/').filter(Boolean);
    let cur = '/';
    for (let i = 0; i < parts.length; i++) {
      const next = childOf(cur, parts[i]);
      const n = nodes.get(next);
      const last = i === parts.length - 1;
      if (!n) {
        if (last) return next; // the caller decides whether a missing leaf is an error
        throw err('ENOENT', 'resolve', p);
      }
      if (n.type === 'symlink' && (!last || follow)) {
        const t = n.target.startsWith('/') ? n.target : childOf(cur, n.target);
        cur = real(t, true, depth + 1);
        if (!last && nodes.get(cur)?.type !== 'dir') throw err(nodes.has(cur) ? 'ENOTDIR' : 'ENOENT', 'resolve', p);
        continue;
      }
      if (!last && n.type !== 'dir') throw err('ENOTDIR', 'resolve', p);
      cur = next;
    }
    return cur;
  }
  const need = (p, op, follow = true) => {
    const r = real(p, follow);
    const n = nodes.get(r);
    if (!n) throw err('ENOENT', op, p);
    return [r, n];
  };
  const subtree = (r) => [...nodes.keys()].filter((k) => k === r || k.startsWith(r === '/' ? '/' : `${r}/`));

  const fs = {
    sync: false,
    env: o.env || { home: '/Users/test', cwd: '/', pid: 4242, cpus: 4, repoRoot: null },
    nodes,
    async list(dir) {
      await wait();
      const [r, n] = need(dir, 'scandir');
      if (n.type !== 'dir') throw err('ENOTDIR', 'scandir', dir);
      const out = [];
      for (const [k, v] of nodes) if (k !== '/' && parentOf(k) === r) out.push({ name: nameOf(k), type: v.type });
      return out;
    },
    async stat(p) {
      await wait();
      const [, n] = need(p, 'stat');
      return { size: n.type === 'file' ? n.data.length : 4096, mtimeMs: n.mtimeMs, isFile: n.type === 'file', isDir: n.type === 'dir' };
    },
    async read(p) {
      await wait();
      const [, n] = need(p, 'open');
      if (n.type !== 'file') throw err('EISDIR', 'read', p);
      return n.data.slice();
    },
    async realpath(p) {
      await wait();
      return need(p, 'realpath')[0];
    },
    async mkdir(p) {
      await wait();
      const parts = norm(p).split('/').filter(Boolean);
      let cur = '/';
      for (const s of parts) {
        const next = real(childOf(cur, s));
        const n = nodes.get(next);
        if (!n) {
          nodes.set(next, { type: 'dir', mtimeMs: ++clock });
          touch(parentOf(next));
        } else if (n.type !== 'dir') throw err('EEXIST', 'mkdir', p);
        cur = next;
      }
    },
    async write(p, data) {
      await wait();
      const r = real(p);
      const par = nodes.get(parentOf(r));
      if (!par) throw err('ENOENT', 'open', p);
      if (par.type !== 'dir') throw err('ENOTDIR', 'open', p);
      if (nodes.get(r)?.type === 'dir') throw err('EISDIR', 'open', p);
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
      nodes.set(r, { type: 'file', data: bytes, mtimeMs: ++clock });
      touch(parentOf(r));
    },
    async rename(a, b) {
      await wait();
      const [ra] = need(a, 'rename', false);
      const rb = real(b, false);
      if (!nodes.has(parentOf(rb))) throw err('ENOENT', 'rename', b);
      const nb = nodes.get(rb);
      if (nb?.type === 'dir' && subtree(rb).length > 1) throw err('ENOTEMPTY', 'rename', b);
      const moved = subtree(ra).map((k) => [k, nodes.get(k)]);
      for (const [k] of moved) nodes.delete(k);
      if (nb) nodes.delete(rb);
      for (const [k, v] of moved) nodes.set(rb + k.slice(ra.length), v);
      touch(parentOf(ra));
      touch(parentOf(rb));
    },
    async remove(p) {
      await wait();
      let r;
      try {
        r = real(p, false);
      } catch {
        return; // force: a missing parent is fine too
      }
      if (!nodes.has(r) || r === '/') return;
      for (const k of subtree(r)) nodes.delete(k);
      touch(parentOf(r));
    },
    async link(a, b) {
      await wait();
      const [, n] = need(a, 'link');
      const rb = real(b, false);
      if (nodes.has(rb)) throw err('EEXIST', 'link', b);
      if (!nodes.has(parentOf(rb))) throw err('ENOENT', 'link', b);
      nodes.set(rb, { type: 'file', data: n.data, mtimeMs: n.mtimeMs });
      touch(parentOf(rb));
    },
    async freeBytes() {
      await wait();
      return o.freeBytes === undefined ? 1e12 : o.freeBytes;
    },
    async encoders() {
      await wait();
      return o.encoders ? o.encoders() : { ffmpeg: true, afconvert: false, ffmpegPath: '/usr/local/bin/ffmpeg' };
    },
    async convert(job, ctx) {
      await wait();
      if (!o.convert) return { ok: false, msg: 'no converter' };
      return o.convert(job, ctx, fs);
    },
    tick: () => new Promise((r) => setTimeout(r, 0)),

    // ---- test-side helpers (not part of the adapter contract)
    /** Add a node directly (parents are created). */
    put(p, node) {
      const r = norm(p);
      const parts = r.split('/').filter(Boolean);
      let cur = '/';
      for (const s of parts.slice(0, -1)) {
        cur = childOf(cur, s);
        if (!nodes.has(cur)) nodes.set(cur, { type: 'dir', mtimeMs: ++clock });
      }
      nodes.set(r, { mtimeMs: ++clock, ...node });
    },
    /** Files under `dir` (lexical), as { rel → Uint8Array }. */
    filesUnder(dir) {
      const r = norm(dir);
      const out = {};
      for (const [k, v] of nodes) if (k.startsWith(`${r}/`) && v.type === 'file') out[k.slice(r.length + 1)] = v.data;
      return out;
    },
  };
  return fs;
}
