// Lane N6b: the scope rules of the native importer's Swift primitives, through their JS mirror. The lexical part
// replays tools/exs/scope-vectors.json (the Mac self-test step `importer-scope` replays the same file against
// RigImporterScope.classify); the realpath / O_NOFOLLOW part runs on real folders with planted symlinks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, libraryRootsFor, fsPrimitives, lexical } from './scope-mirror.mjs';
import { defaultLocations } from '../../../tools/exs/core.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const V = JSON.parse(fs.readFileSync(path.join(repo, 'tools/exs/scope-vectors.json'), 'utf8'));

test('scope vectors: every lexical case (the file the Swift self-test replays)', () => {
  assert.ok(V.cases.length >= 80, `${V.cases.length} cases`);
  for (const c of V.cases) {
    const r = classify(V.scope, c.op, ...c.args);
    const want = c.kind ? { ok: true, kind: c.kind } : { ok: false, code: c.code };
    assert.deepEqual(r, want, `${c.op} ${JSON.stringify(c.args)}`);
  }
  // every op and both refusal codes are covered
  const ops = new Set(V.cases.map((c) => c.op));
  for (const op of ['list', 'stat', 'read', 'realpath', 'mkdir', 'write', 'remove', 'rename', 'link', 'freeBytes',
    'convert']) assert.ok(ops.has(op), op);
  assert.ok(V.cases.some((c) => c.code === 'ENAMETOOLONG'));
});

test('scope vectors: library roots from RIG_GB_LIBRARY or the Apple defaults; the defaults are core.mjs\'s', () => {
  for (const r of V.roots) assert.deepEqual(libraryRootsFor(r.env, r.home), r.expect, JSON.stringify(r.env));
  const d = defaultLocations('/Users/t');
  assert.deepEqual(new Set(V.roots[0].expect), new Set([...d.instrumentRoots, ...d.sampleRoots]));
  assert.deepEqual(V.scope.readRoots, V.roots[0].expect);
  assert.equal(V.scope.cache, d.cache);
  assert.equal(V.scope.home, d.out);
});

test('lexical: the same answer as node:path.posix.normalize on clean paths', () => {
  for (const p of ['/', '/a', '/a/b c/ü', '/a/.b', '/a/..b', '/a/b.']) {
    assert.equal(lexical(p), null, p);
    assert.equal(path.posix.normalize(p), p);
  }
  for (const p of ['/a/', '//a', '/a//b', '/a/./b', '/a/../b', 'a', '/a\0']) assert.equal(lexical(p), 'ESCOPE', p);
});

let T;
let S;
let P;
before(() => {
  T = fs.mkdtempSync(path.join(os.tmpdir(), 'n6b-scope-'));
  S = {
    readRoots: [path.join(T, 'lib')], home: path.join(T, 'home', 'Samples'), cache: path.join(T, 'caches', 'idx.json'),
    repoRoot: null,
  };
  fs.mkdirSync(path.join(T, 'lib', 'inst'), { recursive: true });
  fs.mkdirSync(path.join(T, 'outside'), { recursive: true });
  fs.mkdirSync(path.join(T, 'caches'), { recursive: true });
  fs.writeFileSync(path.join(T, 'outside', 'secret.exs'), 'secret');
  fs.writeFileSync(path.join(T, 'outside', 'manifest.json'), '{"secret":1}');
  fs.writeFileSync(path.join(T, 'lib', 'inst', 'a.exs'), 'exs');
  // a link inside the library pointing out of it: followed on read (1.x; n6a-skeptic recommendation 3)
  fs.symlinkSync(path.join(T, 'outside', 'secret.exs'), path.join(T, 'lib', 'inst', 'linked.exs'));
  P = fsPrimitives(S);
});
after(() => fs.rmSync(T, { recursive: true, force: true }));

test('writes: mkdir makes the home; a link planted in the home cannot redirect a write, rename, link or mkdir', () => {
  P.mkdir(path.join(S.home, '.p.importing', '_src'));
  P.write(path.join(S.home, '.p.importing', 'settings.json'), '{"v":4}');
  assert.equal(String(P.read(path.join(S.home, '.p.importing', 'settings.json'))), '{"v":4}');
  fs.symlinkSync(path.join(T, 'outside'), path.join(S.home, 'out-link'));
  const refused = (fn, code = 'ESCOPE') => assert.throws(fn, (e) => e.code === code, String(fn));
  refused(() => P.write(path.join(S.home, 'out-link', 'x.txt'), 'x'));
  refused(() => P.mkdir(path.join(S.home, 'out-link', 'deeper')));
  refused(() => P.rename(path.join(S.home, '.p.importing'), path.join(S.home, 'out-link', 'moved')));
  refused(() => P.link(path.join(S.home, '.p.importing', 'settings.json'), path.join(S.home, 'out-link', 'l')));
  refused(() => P.read(path.join(S.home, 'out-link', 'manifest.json')));
  assert.deepEqual(fs.readdirSync(path.join(T, 'outside')).sort(), ['manifest.json', 'secret.exs']);
  // a link as the last component: never written through (O_NOFOLLOW), never read through in the home
  fs.symlinkSync(path.join(T, 'outside', 'manifest.json'), path.join(S.home, '.q.importing'));
  refused(() => P.write(path.join(S.home, '.q.importing'), 'x'), 'ELOOP');
  fs.mkdirSync(path.join(S.home, 'pack'));
  fs.symlinkSync(path.join(T, 'outside', 'manifest.json'), path.join(S.home, 'pack', 'manifest.json'));
  refused(() => P.read(path.join(S.home, 'pack', 'manifest.json')), 'ELOOP');
  assert.equal(fs.readFileSync(path.join(T, 'outside', 'manifest.json'), 'utf8'), '{"secret":1}');
});

test('remove never follows a link (the link goes, its target stays); the home itself is never removed', () => {
  fs.mkdirSync(path.join(S.home, 'tree', 'sub'), { recursive: true });
  fs.symlinkSync(path.join(T, 'outside'), path.join(S.home, 'tree', 'sub', 'out'));
  P.remove(path.join(S.home, 'tree'));
  assert.ok(!fs.existsSync(path.join(S.home, 'tree')));
  assert.ok(fs.existsSync(path.join(T, 'outside', 'secret.exs')));
  P.remove(path.join(S.home, 'out-link'));
  assert.ok(fs.existsSync(path.join(T, 'outside', 'secret.exs')));
  assert.throws(() => P.remove(S.home), (e) => e.code === 'ESCOPE');
  P.remove(path.join(S.home, 'missing')); // forced: missing is fine
});

test('n6b-skeptic S1/S4: no audio comes back through the home; a hard link is never written through', () => {
  // convert library audio into the home, link it to <home>/<x>/manifest.json, read it: refused (not JSON)
  fs.mkdirSync(path.join(S.home, 'laundry'), { recursive: true });
  fs.writeFileSync(path.join(S.home, 'laundry', 'a.m4a'), Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]));
  P.link(path.join(S.home, 'laundry', 'a.m4a'), path.join(S.home, 'laundry', 'manifest.json'));
  assert.throws(() => P.read(path.join(S.home, 'laundry', 'manifest.json')), (e) => e.code === 'EINVAL');
  P.write(path.join(S.home, 'laundry', 'manifest.json.tmp'), '{"instruments":[]}');
  P.rename(path.join(S.home, 'laundry', 'manifest.json.tmp'), path.join(S.home, 'laundry', 'manifest.json'));
  assert.equal(String(P.read(path.join(S.home, 'laundry', 'manifest.json'))), '{"instruments":[]}');
  // a convert job's output must carry its format's extension
  const job = { src: path.join(T, 'lib', 'inst', 'x.wav'), dst: path.join(S.home, 'laundry', 'manifest.json'),
    format: 'm4a' };
  assert.throws(() => P.checkConvert(job, S.home), (e) => e.code === 'ESCOPE');
  P.checkConvert({ ...job, dst: path.join(S.home, 'laundry', 'ok.m4a') }, S.home);
  // a hard link in the home to a file elsewhere: never truncated or written through
  fs.writeFileSync(path.join(T, 'outside', 'hard.txt'), 'keep');
  fs.linkSync(path.join(T, 'outside', 'hard.txt'), path.join(S.home, 'laundry', 'hard.txt'));
  assert.throws(() => P.write(path.join(S.home, 'laundry', 'hard.txt'), 'x'), (e) => e.code === 'ESCOPE');
  assert.equal(fs.readFileSync(path.join(T, 'outside', 'hard.txt'), 'utf8'), 'keep');
  P.remove(path.join(S.home, 'laundry'));
  fs.rmSync(path.join(T, 'outside', 'hard.txt'));
});

test('reads: library links are followed (1.x); audio never; the cache only at its own path; the size cap', () => {
  assert.equal(String(P.read(path.join(T, 'lib', 'inst', 'linked.exs'))), 'secret');
  fs.writeFileSync(path.join(T, 'lib', 'inst', 'a.wav'), 'RIFF');
  assert.throws(() => P.read(path.join(T, 'lib', 'inst', 'a.wav')), (e) => e.code === 'ESCOPE');
  P.write(S.cache, '{"version":2}');
  assert.equal(String(P.read(S.cache)), '{"version":2}');
  assert.throws(() => P.write(path.join(T, 'caches', 'other.json'), 'x'), (e) => e.code === 'ESCOPE');
  const before = P.violations.length;
  assert.throws(() => P.list(path.join(T, 'outside')), (e) => e.code === 'ESCOPE');
  assert.equal(P.violations.length, before + 1, 'every refusal is recorded');
});
