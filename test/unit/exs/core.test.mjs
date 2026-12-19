// N6a: the importer core's own pieces: the pure path helper against node:path.posix, the sync / async drivers, the
// scope guard's rules and error shape, the `native` encoder slot (for N6b), and errors from the adapter. The
// end-to-end parity with the 1.x importer is core-parity.test.mjs; the browser load is core-browser.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import P from '../../../tools/exs/posix-path.mjs';
import * as C from '../../../tools/exs/core.mjs';
import { memoryAdapter } from './memory-adapter.mjs';
import { buildLibrary } from './fake-library.mjs';
import { loadInto } from './parity-scenarios.mjs';

test('posix-path = node:path.posix (fixed cases and a seeded sweep)', () => {
  const N = path.posix;
  const atoms = ['', '/', '//', '.', '..', 'a', 'b.c', '.x', '..x', '...', 'a.', 'é z', 'Sampler Files', 'x.exs'];
  let seed = 7;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed % n;
  };
  let n = 0;
  for (let k = 0; k < 20000; k++) {
    let s = '';
    for (let i = 0, m = 1 + rnd(5); i < m; i++) s += atoms[rnd(atoms.length)] + (rnd(2) ? '/' : '');
    const t = atoms[rnd(atoms.length)];
    for (const f of ['normalize', 'dirname', 'basename', 'extname', 'isAbsolute']) {
      assert.equal(P[f](s), N[f](s), `${f}(${JSON.stringify(s)})`);
      n++;
    }
    assert.equal(P.join(s, t), N.join(s, t), `join(${JSON.stringify([s, t])})`);
    assert.equal(P.join(t, s, t), N.join(t, s, t));
    assert.equal(P.resolveFrom('/cwd/x', s, t), N.resolve('/cwd/x', s, t), `resolve(${JSON.stringify([s, t])})`);
    n += 3;
  }
  assert.ok(n > 150000);
  assert.equal(P.sep, '/');
});

test('runSync refuses an adapter that returns Promises; runAsync throws rejections back into the generator', async () => {
  function* g(A) {
    try {
      return yield A.stat('/x');
    } catch (e) {
      return `caught ${e.code}`;
    }
  }
  assert.throws(() => C.runSync(g({ stat: async () => ({}) })), /returned a Promise/);
  const rejecting = { stat: () => Promise.reject(Object.assign(new Error('no'), { code: 'ENOENT' })) };
  assert.equal(await C.runAsync(g(rejecting)), 'caught ENOENT');
  const throwing = {
    stat: () => {
      throw Object.assign(new Error('no'), { code: 'EACCES' });
    },
  };
  assert.equal(C.runSync(g(throwing)), 'caught EACCES');
  // n6a-skeptic F2: the refused Promise is handled, so its rejection cannot crash the process
  let unhandled = 0;
  const onUnhandled = () => unhandled++;
  process.on('unhandledRejection', onUnhandled);
  try {
    assert.throws(() => C.runSync(g(rejecting)), /returned a Promise/);
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  assert.equal(unhandled, 0);
});

test('buffer-shim = Node Buffer for what parser.mjs calls (BOM kept, invalid UTF-8, latin1, reads)', async () => {
  const { ShimBuffer } = await import('../../../tools/exs/buffer-shim.mjs');
  const cases = [[0xef, 0xbb, 0xbf, 0x41], [0x41, 0xef, 0xbb, 0xbf], [0xc3, 0x28], [0xe2, 0x82], [0xff, 0x41],
    [0xf0, 0x9f, 0x8e, 0xb9], [0x80, 0xfe, 0x00, 0x7f, 0xa0, 0xe9]];
  for (const c of cases) {
    for (const enc of ['utf8', 'latin1']) {
      for (const [s, e] of [[0, c.length], [1, c.length], [0, 99], [-1, 2], [3, 1]]) {
        assert.equal(ShimBuffer.from(c).toString(enc, s, e), Buffer.from(c).toString(enc, s, e), `${enc} ${c} ${s}..${e}`);
      }
    }
  }
  const bytes = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 200) & 255);
  const [a, b] = [ShimBuffer.from(bytes), Buffer.from(bytes)];
  for (let o = 0; o <= 12; o++) {
    for (const m of ['readUInt32LE', 'readUInt32BE', 'readInt32LE', 'readInt32BE', 'readInt8']) {
      assert.equal(a[m](o), b[m](o), `${m}(${o})`);
    }
  }
  assert.ok(a.subarray(2) instanceof ShimBuffer, 'subarray keeps the class');
});

test('scopedAdapter: reads under the roots / home / cache, writes under the home, lexical paths only, ESCOPE', async () => {
  const M = memoryAdapter();
  M.put('/lib/a.exs', { type: 'file', data: new Uint8Array([1]) });
  M.put('/home/out/x', { type: 'file', data: new Uint8Array([2]) });
  M.put('/etc/secret', { type: 'file', data: new Uint8Array([3]) });
  const S = C.scopedAdapter(M, { readRoots: ['/lib'], outHome: '/home/out', cache: '/cache/idx.json', repoRoot: '/repo' });
  const code = async (p) => {
    try {
      await p;
      return 'ok';
    } catch (e) {
      return e.code;
    }
  };
  assert.equal(await code(S.read('/lib/a.exs')), 'ok');
  assert.equal(await code(S.read('/home/out/x')), 'ok');
  assert.equal(await code(S.read('/etc/secret')), 'ESCOPE');
  assert.equal(await code(S.read('/lib/../etc/secret')), 'ESCOPE', 'not normalized: refused, never resolved');
  assert.equal(await code(S.read('lib/a.exs')), 'ESCOPE', 'relative');
  assert.equal(await code(S.read('/libx/a.exs')), 'ESCOPE', 'a sibling with the same prefix');
  assert.equal(await code(S.write('/lib/b', 'x')), 'ESCOPE', 'the library is read-only');
  assert.equal(await code(S.write('/home/out/y', 'x')), 'ok');
  assert.equal(await code(S.mkdir('/cache')), 'ok', 'the cache folder');
  assert.equal(await code(S.write('/cache/idx.json', '{}')), 'ok', 'the cache file');
  assert.equal(await code(S.write('/cache/other.json', '{}')), 'ESCOPE');
  assert.equal(await code(S.rename('/home/out/y', '/lib/y')), 'ESCOPE');
  assert.equal(await code(S.remove('/home')), 'ESCOPE', 'the home itself may go, its parent not');
  assert.equal(await code(S.link('/lib/a.exs', '/home/out/z')), 'ESCOPE', 'links only inside the home');
  assert.equal(await code(S.realpath('/')), 'ok', 'an ancestor of the home (checkOutDir walk-up)');
  assert.equal(await code(S.realpath('/repo/app/x')), 'ENOENT', 'under repoRoot: allowed, then missing');
  assert.equal(await code(S.realpath('/etc/secret')), 'ESCOPE');
  assert.equal(await code(S.freeBytes('/home')), 'ok');
  assert.equal(await code(S.convert({ src: '/etc/secret', dst: '/home/out/a.m4a' }, { tmpDir: '/home/out' })), 'ESCOPE');
  assert.equal(await code(S.convert({ src: '/lib/a.exs', dst: '/tmp/a.m4a' }, { tmpDir: '/home/out' })), 'ESCOPE');
  assert.deepEqual(S.violations.map((v) => v.method), ['read', 'read', 'read', 'read', 'write', 'write', 'rename', 'remove', 'link', 'realpath', 'convert', 'convert']);
  assert.deepEqual(Object.values(C.ADAPTER_METHODS).flat().sort(), ['convert', 'encoders', 'freeBytes', 'link', 'list', 'mkdir', 'read', 'realpath', 'remove', 'rename', 'stat', 'write']);
});

test('native encoder slot (N6b): auto picks it after ffmpeg; m4a at 48 kHz; parallel jobs; Node never reports it', async () => {
  assert.deepEqual(C.chooseEncoder({ encoder: 'auto' }, { ffmpeg: false, afconvert: true, native: true }), { encoder: 'native', format: 'm4a', bitrate: 192000, rate: 48000, note: undefined });
  assert.equal(C.chooseEncoder({ encoder: 'auto' }, { ffmpeg: true, afconvert: true, native: true }).encoder, 'ffmpeg');
  assert.match(C.chooseEncoder({ encoder: 'native', format: 'mp3' }, { native: true }).note, /native cannot write mp3/);
  assert.match(C.chooseEncoder({ encoder: 'native' }, { native: false }).error, /not available/);
  const L = buildLibrary();
  try {
    const jobs = [];
    let inFlight = 0;
    let most = 0;
    const M = memoryAdapter({
      env: { home: '/Users/t', cwd: '/', pid: 9, cpus: 8, repoRoot: null },
      encoders: () => ({ ffmpeg: false, afconvert: false, native: true }),
      convert: async (job, ctx, A) => {
        jobs.push(job);
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight--;
        await A.write(job.dst, await A.read(job.src));
        return { ok: true };
      },
    });
    loadInto(M, L.T);
    const core = C.createImporterCore(M);
    const scan = await core.scanLibrary({ roots: [L.lib], out: L.out, cache: L.cache });
    assert.deepEqual(scan.encoder, { encoder: 'native', format: 'm4a', ffmpeg: false, afconvert: false, native: true, error: null });
    const r = await core.importInstruments({ roots: [L.lib], out: L.out, cache: L.cache, exsPaths: [scan.instruments[0].exsPath] });
    assert.equal(r.ok, true);
    assert.deepEqual([r.encoder, r.format, r.results[0].ok, r.results[0].notes], ['native', 'm4a', true, 27]);
    assert.equal(most, 4, 'defaultJobs(8 cpus) = 4 in flight');
    const one = jobs.find((j) => !j.dst.includes('.probe-'));
    assert.deepEqual(Object.keys(one).sort(), ['bitrate', 'dst', 'encoder', 'fadeOutSec', 'format', 'gainDb', 'highpassHz', 'rate', 'segments', 'src', 'totalSec']);
    assert.deepEqual([one.encoder, one.format, one.rate, one.bitrate, one.highpassHz, one.gainDb], ['native', 'm4a', 48000, 192000, 10, -1]);
    assert.match(one.dst, /\/\.test-grand-piano\.importing\/_src\/[0-9a-f]{16}\.m4a$/);
    assert.equal(M.filesUnder(L.out)['test-grand-piano/manifest.json'] instanceof Uint8Array, true);
  } finally {
    L.cleanup();
  }
});

test('an adapter error while installing fails that instrument (reason "error"), the run goes on', async () => {
  const L = buildLibrary();
  try {
    const M = memoryAdapter({
      env: { home: '/Users/t', cwd: '/', pid: 9, cpus: 4, repoRoot: null },
      convert: async (job, ctx, A) => {
        await A.write(job.dst, await A.read(job.src));
        return { ok: true };
      },
    });
    loadInto(M, L.T);
    const write = M.write;
    M.write = (p, d) => (p.endsWith('/manifest.json') && p.includes('test-grand-piano')
      ? Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }))
      : write(p, d));
    const core = C.createImporterCore(M);
    const exs = (n) => `${L.lib}/Sampler Instruments/${n}.exs`;
    const r = await core.importInstruments({ roots: [L.lib], out: L.out, cache: L.cache, exsPaths: [exs('Test Grand Piano'), exs('Test Strings Ensemble')] });
    assert.deepEqual(r.results.map((x) => [x.id, x.ok, x.reason ?? null, x.message ?? null]), [
      ['test-grand-piano', false, 'error', 'ENOSPC: no space left'], ['test-strings-ensemble', true, null, null]]);
  } finally {
    L.cleanup();
  }
});

test('n6a-skeptic F3: an out folder with a trailing "/" or "./" imports through the scope guard', async () => {
  const L = buildLibrary();
  try {
    const M = memoryAdapter({
      env: { home: '/Users/t', cwd: '/', pid: 9, cpus: 4, repoRoot: null },
      convert: async (job, ctx, A) => {
        await A.write(job.dst, await A.read(job.src));
        return { ok: true };
      },
    });
    loadInto(M, L.T);
    const S = C.scopedAdapter(M, { readRoots: [L.lib], outHome: L.out, cache: L.cache });
    const core = C.createImporterCore(S);
    for (const out of [`${L.out}/`, `${L.out}/./sub`]) {
      const r = await core.importInstruments({
        roots: [L.lib], out, cache: L.cache, allowedOut: [L.out], freeBytes: 1e12,
        exsPaths: [`${L.lib}/Sampler Instruments/Test Grand Piano.exs`],
      });
      assert.deepEqual(r.results.map((x) => [x.ok, x.reason ?? null]), [[true, null]], out);
    }
    assert.ok(M.filesUnder(L.out)['sub/test-grand-piano/manifest.json'] instanceof Uint8Array);
    assert.deepEqual(S.violations.filter((v) => v.method !== 'realpath'), []);
  } finally {
    L.cleanup();
  }
});
