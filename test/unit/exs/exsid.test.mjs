// EXSID: importer ids for non-Latin names (CONTRACT_CHANGES "EXSID"). 1.x slugged every all-Japanese / Chinese /
// Cyrillic … name to "instrument": the scan listed one of them, a run imported one, and the next import replaced the
// first one's folder. Now slugify adds a name hash where letters are lost, and assignIds never hands out a folder that
// holds another instrument: a re-import updates its own folder (including a 1.x "instrument" pack), everything else
// takes the next free id. SYNTHETIC library only (fake-library.mjs: writer.mjs .exs, generated WAVs, a fake ffmpeg).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { buildLibrary, repo } from './fake-library.mjs';
import { scanLibrary, importInstruments } from '../../../tools/exs/importer.mjs';
import { slugify, legacySlug, nameHash } from '../../../tools/exs/mapping.mjs';
import * as C from '../../../tools/exs/core.mjs';
import { memoryAdapter } from './memory-adapter.mjs';
import { loadInto } from './parity-scenarios.mjs';

const { scanUserSamples } = createRequire(import.meta.url)(path.join(repo, 'server.js'));
const CLI = path.join(repo, 'tools/import-garageband.mjs');

let L;
const saved = {};
const COPIES = { 'ピアノ': 'Test Grand Piano', 'ストリングス': 'Test Strings Ensemble', 'Piano!': 'Test Grand Piano',
  'Piano?': 'Test Grand Piano' };
before(() => {
  L = buildLibrary();
  const inst = path.join(L.lib, 'Sampler Instruments');
  for (const [to, from] of Object.entries(COPIES)) {
    fs.copyFileSync(path.join(inst, `${from}.exs`), path.join(inst, `${to}.exs`));
  }
  for (const k of ['FFMPEG', 'AFCONVERT', 'FAKE_FFMPEG_MS']) saved[k] = process.env[k];
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  L.cleanup();
});
let out;
let n = 0;
beforeEach(() => {
  process.env.FFMPEG = L.ffmpeg;
  process.env.AFCONVERT = L.noBin;
  process.env.FAKE_FFMPEG_MS = '0';
  out = path.join(L.T, `out-${++n}`); // a fresh My Samples folder per test
});

const exs = (name) => path.join(L.lib, 'Sampler Instruments', `${name}.exs`);
const run = (names) => importInstruments({
  roots: [L.lib], out, cache: L.cache, allowedOut: [out], freeBytes: 1e12, jobs: 2, exsPaths: names.map(exs),
});
const folders = () => fs.readdirSync(out).filter((f) => !f.startsWith('.')).sort();
const manifest = (id) => JSON.parse(fs.readFileSync(path.join(out, id, 'manifest.json'), 'utf8')).instruments[0];
const ok = (r) => r.results.map((x) => [x.name, x.id, x.ok]);
const JA = slugify('ピアノ');
const JA2 = slugify('ストリングス');

test('two all-Japanese instruments: two ids, two folders, two manifests; the names keep their script', async () => {
  assert.match(JA, /^instrument-[0-9a-f]{8}$/);
  assert.match(JA2, /^instrument-[0-9a-f]{8}$/);
  assert.notEqual(JA, JA2);
  const s = scanLibrary({ roots: [L.lib], out, cache: L.cache });
  const byName = Object.fromEntries(s.instruments.map((i) => [i.name, i.id]));
  assert.equal(byName['ピアノ'], JA, '1.x listed only one of the two (both "instrument", deduped)');
  assert.equal(byName['ストリングス'], JA2);
  const r = await run(['ピアノ', 'ストリングス']);
  assert.deepEqual(ok(r), [['ピアノ', JA, true], ['ストリングス', JA2, true]]);
  assert.deepEqual(folders(), [JA, JA2].sort());
  assert.deepEqual([manifest(JA).id, manifest(JA).name, manifest(JA).source],
    [JA, 'ピアノ (EXS)', 'EXS Sampler Instruments/ピアノ.exs']);
  assert.deepEqual([manifest(JA2).id, manifest(JA2).name], [JA2, 'ストリングス (EXS)']);
  // the rescan (importer list) and My Samples (server.js scanUserSamples) both show the original names
  const again = scanLibrary({ roots: [L.lib], out, cache: L.cache }).instruments.filter((i) => i.installed);
  assert.deepEqual(again.map((i) => [i.name, i.id]).sort(), [['ストリングス', JA2], ['ピアノ', JA]].sort());
  const mySamples = await scanUserSamples([out], 'tok');
  assert.deepEqual(mySamples.errors, []);
  assert.deepEqual(mySamples.instruments.map((i) => [i.id, i.name, i.pack]).sort(),
    [[JA, 'ピアノ (EXS)', JA], [JA2, 'ストリングス (EXS)', JA2]].sort());
});

test('a re-import updates its own folder in place (same id, no second folder)', async () => {
  await run(['ピアノ', 'ストリングス']);
  fs.writeFileSync(path.join(out, JA, 'stale.txt'), 'from the first import');
  const r = await run(['ピアノ']);
  assert.deepEqual(ok(r), [['ピアノ', JA, true]]);
  assert.deepEqual(folders(), [JA, JA2].sort());
  assert.ok(!fs.existsSync(path.join(out, JA, 'stale.txt')), 'replaced atomically, as 1.x');
  assert.equal(manifest(JA2).name, 'ストリングス (EXS)', 'the other instrument is untouched');
});

test('different names, one 1.x id, in one run: the second gets the name hash (1.x kept only one)', async () => {
  const r = await run(['Piano!', 'Piano?', 'ピアノ']);
  const h = `piano-${nameHash('Piano?')}`;
  assert.deepEqual(ok(r), [['Piano!', 'piano', true], ['Piano?', h, true], ['ピアノ', JA, true]]);
  assert.deepEqual([manifest('piano').source, manifest(h).source],
    ['EXS Sampler Instruments/Piano!.exs', 'EXS Sampler Instruments/Piano?.exs']);
  // the same name twice (the GarageBand + Logic copies) is still one instrument: dedupe, as 1.x
  const twice = await run(['Piano!', 'Piano!']);
  assert.deepEqual(ok(twice), [['Piano!', 'piano', true]]);
});

test('a folder holding another instrument, a hand-made pack or a patch pack is never overwritten', async () => {
  await run(['Piano!']);
  const r = await run(['Piano?']); // "piano" holds Piano!'s pack → Piano? takes its hashed id
  const h = `piano-${nameHash('Piano?')}`;
  assert.deepEqual(ok(r), [['Piano?', h, true]]);
  assert.equal(manifest('piano').source, 'EXS Sampler Instruments/Piano!.exs');
  // re-imports keep to their own folders, whichever order they come in
  assert.deepEqual(ok(await run(['Piano?', 'Piano!'])), [['Piano?', h, true], ['Piano!', 'piano', true]]);
  // a hand-made pack (no `source`) and a patch-pack folder (songs only) at an instrument's id
  fs.mkdirSync(path.join(out, 'test-grand-piano'), { recursive: true });
  const mine = JSON.stringify({ instruments: [{ id: 'mine', name: 'My own piano', layers: [] }] });
  fs.writeFileSync(path.join(out, 'test-grand-piano', 'manifest.json'), mine);
  fs.mkdirSync(path.join(out, 'test-strings-ensemble', 'songs'), { recursive: true });
  fs.writeFileSync(path.join(out, 'test-strings-ensemble', 'songs', 'a.json'), '[]');
  const s = scanLibrary({ roots: [L.lib], out, cache: L.cache });
  const tg = s.instruments.find((i) => i.name === 'Test Grand Piano');
  assert.deepEqual([tg.id, tg.installed], [`test-grand-piano-${nameHash('Test Grand Piano')}`, false]);
  const r2 = await run(['Test Grand Piano', 'Test Strings Ensemble']);
  assert.deepEqual(r2.results.map((x) => [x.id, x.ok]), [
    [`test-grand-piano-${nameHash('Test Grand Piano')}`, true],
    [`test-strings-ensemble-${nameHash('Test Strings Ensemble')}`, true],
  ]);
  assert.equal(fs.readFileSync(path.join(out, 'test-grand-piano', 'manifest.json'), 'utf8'), mine);
  assert.equal(fs.readFileSync(path.join(out, 'test-strings-ensemble', 'songs', 'a.json'), 'utf8'), '[]');
});

test('a pack 1.x made at "instrument" keeps its folder and id on re-import; other names go elsewhere', async () => {
  // what 1.x wrote for ピアノ: the same pack at id "instrument" (manifestEntry used plan.id = slugify 1.x)
  await run(['ピアノ']);
  fs.renameSync(path.join(out, JA), path.join(out, 'instrument'));
  const mf = path.join(out, 'instrument', 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.instruments[0].id = 'instrument';
  fs.writeFileSync(mf, JSON.stringify(m, null, 2) + '\n');
  assert.equal(legacySlug('ピアノ'), 'instrument');
  const s = scanLibrary({ roots: [L.lib], out, cache: L.cache });
  const ja = s.instruments.find((i) => i.name === 'ピアノ');
  assert.deepEqual([ja.id, ja.installed], ['instrument', true]);
  const r = await run(['ストリングス', 'ピアノ']);
  assert.deepEqual(ok(r), [['ストリングス', JA2, true], ['ピアノ', 'instrument', true]]);
  assert.deepEqual(folders(), ['instrument', JA2].sort());
  assert.deepEqual([manifest('instrument').id, manifest('instrument').name], ['instrument', 'ピアノ (EXS)']);
  // songs that use user:instrument still find it
  const mySamples = await scanUserSamples([out], 'tok');
  assert.ok(mySamples.instruments.some((i) => i.id === 'instrument' && i.name === 'ピアノ (EXS)'));
});

test('the core over an async in-memory adapter behind the scope guard assigns the same ids', async () => {
  const M = memoryAdapter({
    env: { home: '/Users/t', cwd: '/', pid: 9, cpus: 4, repoRoot: null },
    convert: async (job, ctx, A) => {
      await A.write(job.dst, await A.read(job.src));
      return { ok: true };
    },
  });
  loadInto(M, L.T);
  const mout = path.join(L.T, 'mem-out');
  const S = C.scopedAdapter(M, { readRoots: [L.lib], outHome: mout, cache: L.cache });
  const core = C.createImporterCore(S);
  const o = { roots: [L.lib], out: mout, cache: L.cache, allowedOut: [mout], freeBytes: 1e12 };
  const r = await core.importInstruments({ ...o, exsPaths: ['ピアノ', 'ストリングス', 'Piano!', 'Piano?'].map(exs) });
  assert.deepEqual(ok(r), [['ピアノ', JA, true], ['ストリングス', JA2, true], ['Piano!', 'piano', true],
    ['Piano?', `piano-${nameHash('Piano?')}`, true]]);
  const files = Object.keys(M.filesUnder(mout)).filter((f) => f.endsWith('manifest.json')).sort();
  assert.equal(files.length, 4);
  assert.deepEqual(S.violations.filter((v) => v.method !== 'realpath'), []);
});

test('CLI: ids per instrument, a re-import in place, --id still works and refuses another instrument\'s folder', () => {
  const cli = (args) => spawnSync(process.execPath,
    [CLI, '--root', L.lib, '--cache', L.cache, '--out', out, ...args],
    { encoding: 'utf8', env: { ...process.env, FFMPEG: L.ffmpeg, AFCONVERT: L.noBin } });
  let r = cli(['--import', 'ピアノ', '--import', 'ストリングス', '--import', 'Piano!', '--import', 'Piano?']);
  assert.equal(r.status, 0, r.stderr);
  const h = `piano-${nameHash('Piano?')}`;
  assert.deepEqual(folders(), [JA, JA2, 'piano', h].sort());
  r = cli(['--import', 'ピアノ']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(folders().length, 4, 're-import: no new folder');
  r = cli(['--import', 'Piano?', '--id', 'piano']); // "piano" holds Piano!
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--id piano: .* already holds another instrument/);
  assert.equal(manifest('piano').source, 'EXS Sampler Instruments/Piano!.exs');
  r = cli(['--import', 'Piano!', '--id', 'piano', '--name', 'Bang Piano']); // its own folder: fine
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([manifest('piano').id, manifest('piano').name], ['piano', 'Bang Piano (EXS)']);
  r = cli(['--import', 'ピアノ', '--id', 'jp-piano']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([manifest('jp-piano').id, manifest('jp-piano').name], ['jp-piano', 'ピアノ (EXS)']);
});

test('exsid-skeptic F1: an empty folder (or only a .DS_Store) at the id is free: the re-import refills it', async () => {
  fs.mkdirSync(path.join(out, 'piano'), { recursive: true });
  fs.writeFileSync(path.join(out, 'piano', '.DS_Store'), 'finder');
  fs.mkdirSync(path.join(out, JA), { recursive: true });
  const r = await run(['Piano!', 'ピアノ']);
  assert.deepEqual(ok(r), [['Piano!', 'piano', true], ['ピアノ', JA, true]]);
  assert.deepEqual(folders(), [JA, 'piano'].sort());
  // a folder with anything else in it (here a stray file) stays taken
  fs.rmSync(path.join(out, 'piano', 'manifest.json'));
  const r2 = await run(['Piano!']);
  assert.equal(r2.results[0].id, `piano-${nameHash('Piano!')}`);
});

test('exsid-skeptic F2: CLI --id keeps the 1.x slug (no hash), so an old command line writes the same folder', () => {
  const r = spawnSync(process.execPath, [CLI, '--root', L.lib, '--cache', L.cache, '--out', out,
    '--import', 'ピアノ', '--id', 'Großer Flügel'], { encoding: 'utf8',
    env: { ...process.env, FFMPEG: L.ffmpeg, AFCONVERT: L.noBin } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(folders(), [legacySlug('Großer Flügel')]);
  assert.equal(legacySlug('Großer Flügel'), 'gro-er-flugel');
});
