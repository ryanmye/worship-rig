// Lane N6b: what the Mac self-test's importer steps (RigSelfTestImporter.swift, unbuilt here) are built on, checked on
// Linux: the .exs it embeds is writer.mjs's bytes for SELFTEST_EXS; the CAF layout its Swift writes (mirrored by
// selftest-library.mjs `caf`) decodes with ffmpeg to the frame-index signal; the core plans exactly the convert jobs
// the cut check assumes (segments, gain −1 dB headroom, the 10 Hz HPF, no fade, m4a at 48 kHz); the Swift CAF / WAV
// writers match the JS ones field by field; and its two page probes parse and run against a fake window.rig.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { exsBytes, caf, wav, CAF_NAME, WAV_NAME, CAF_FRAMES, SELFTEST_SEGMENTS } from './selftest-library.mjs';
import { createImporterCore, planJobs, HPF_HZ } from '../../../tools/exs/core.mjs';
import { nativeNodeAdapter } from './fake-native.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SWIFT = fs.readFileSync(path.join(ROOT, 'native/apple/Sources/Shared/RigSelfTestImporter.swift'), 'utf8');
const AsyncFunction = (async () => {}).constructor;

function rawString(name) {
  const m = new RegExp(`static let ${name} = #"""\\n([\\s\\S]*?)\\n( *)"""#`).exec(SWIFT);
  assert.ok(m, name);
  return m[1].split('\n').map((l) => l.slice(m[2].length)).join('\n');
}

test('the embedded .exs is writer.mjs\'s bytes for SELFTEST_EXS', () => {
  const m = /static let exsBase64 = \[\n([\s\S]*?)\n\s*\]\.joined\(\)/.exec(SWIFT);
  assert.ok(m, 'exsBase64');
  const b64 = [...m[1].matchAll(/"([A-Za-z0-9+/=]+)"/g)].map((x) => x[1]).join('');
  assert.ok(Buffer.from(b64, 'base64').equals(exsBytes()), 'regenerate: node -e "…exsBytes().toString(\'base64\')"');
  assert.match(SWIFT, /static let cafFrames = 120_000/);
  assert.match(SWIFT, /static let wavFrames = 44_100/);
});

test('the Swift CAF / WAV writers write the fields the JS mirror writes', () => {
  // the order of fields in RigSelfTestImporter.caf: caff 1 0 | desc 32 | 48000 lpcm 0 4 1 2 16 | data 4+4n 0
  assert.match(SWIFT, /tag\("caff"\); u16\(1\); u16\(0\)\n\s*tag\("desc"\); i64\(32\)/);
  assert.match(SWIFT, /Double\(48000\)\.bitPattern\.bigEndian/);
  assert.match(SWIFT, /tag\("lpcm"\); u32\(0\); u32\(4\); u32\(1\); u32\(2\); u32\(16\)/);
  assert.match(SWIFT, /tag\("data"\); i64\(Int64\(4 \+ frames \* 4\)\); u32\(0\)/);
  assert.match(SWIFT, /let a = UInt16\(i & 0x7fff\), b = UInt16\(i >> 15\)/);
  const c = caf(10);
  assert.equal(c.length, 8 + 12 + 32 + 12 + 4 + 40);
  assert.equal(c.readInt16BE(68 + 4 * 7), 7);
});

test('ffmpeg decodes the CAF to the frame-index signal (the layout Apple\'s CAF spec gives)', (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return t.skip('no ffmpeg');
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'n6b-caf-'));
  try {
    fs.writeFileSync(path.join(T, 'a.caf'), caf(CAF_FRAMES));
    const r = spawnSync('ffmpeg', ['-v', 'error', '-i', path.join(T, 'a.caf'), '-f', 's16le', '-'],
      { maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, String(r.stderr));
    const pcm = r.stdout;
    assert.equal(pcm.length, CAF_FRAMES * 4);
    for (const i of [0, 1, 32767, 32768, 65536, 98303, 119999]) {
      assert.deepEqual([pcm.readInt16LE(i * 4), pcm.readInt16LE(i * 4 + 2)], [i & 0x7fff, i >> 15], `frame ${i}`);
    }
    const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=sample_rate,channels,codec_name',
      '-of', 'csv=p=0', path.join(T, 'a.caf')], { encoding: 'utf8' });
    assert.equal(p.stdout.trim(), 'pcm_s16be,48000,2');
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});

test('the core plans the jobs the cut check assumes (native m4a 48 kHz, −1 dB, 10 Hz HPF, no fade)', async () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'n6b-lib-'));
  try {
    const lib = path.join(T, 'GB Library Ü');
    fs.mkdirSync(path.join(lib, 'Sampler Instruments'), { recursive: true });
    fs.mkdirSync(path.join(lib, 'Sampler Files'), { recursive: true });
    const exs = path.join(lib, 'Sampler Instruments', 'Selftest Keys.exs');
    fs.writeFileSync(exs, exsBytes());
    fs.writeFileSync(path.join(lib, 'Sampler Files', CAF_NAME), caf());
    fs.writeFileSync(path.join(lib, 'Sampler Files', WAV_NAME), wav());
    const core = createImporterCore(nativeNodeAdapter({ env: { home: '/nonexistent' } }));
    const out = path.join(T, 'Samples');
    const scan = await core.scanLibrary({ roots: [lib], out, cache: path.join(T, 'idx.json') });
    assert.deepEqual(scan.instruments.map((i) => [i.name, i.id, i.found, i.needed, i.notes]),
      [['Selftest Keys', 'selftest-keys', 2, 2, 3]]);
    assert.equal(scan.encoder.native, true);
    const entry = await core.entryFor(exs);
    const index = await core.loadOrBuildIndex([lib], path.join(T, 'idx.json'));
    entry.resolved = await core.resolvePlan(entry, index.index || index, [lib]);
    const st = { encoder: 'native', format: 'm4a', bitrate: 192000, rate: 48000, maxSeconds: 'auto', keepLevels: true };
    const { jobs } = planJobs(entry, st);
    const byNote = Object.fromEntries(jobs.map((j) => [j.p.note, j]));
    for (const [note, segs] of Object.entries(SELFTEST_SEGMENTS)) {
      assert.deepEqual(byNote[note].seg.segments, segs, note);
      assert.equal(byNote[note].gainDb, -1, note);
      assert.equal(byNote[note].seg.truncated, false, note);
    }
    assert.equal(HPF_HZ, 10);
    assert.match(SWIFT, /"format": "m4a", "gainDb": -1, "highpassHz": 10/);
    assert.match(SWIFT, /expected\(\[\(0, 40000\)\]\)/);
    assert.match(SWIFT, /expected\(\[\(50000, 70000\), \(90000, 110000\)\]\)/);
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});

test('the self-test\'s page probes parse and run against a fake window.rig / __rig', async () => {
  const imp = rawString('importProbe');
  const res = rawString('rescanProbe');
  let status = 0;
  const window = {
    rig: {
      garageBandScan: async () => ({ ok: true, encoder: { native: true }, instruments: [
        { key: 'k', name: 'Selftest Keys', id: 'selftest-keys', found: 2, needed: 2 }] }),
      garageBandImport: async (keys) => ({ ok: true, total: keys.length }),
      garageBandStatus: async () => (++status < 3 ? { state: 'importing', items: [], busy: 'import' }
        : { state: 'done', imported: 1, failed: 0, format: 'm4a', items: [{ state: 'done', done: 3, files: 3 }],
          busy: null }),
      onGarageBandProgress: () => () => {},
    },
    __rig: {
      controller: { rescanUserSamples: async () => ({ count: 2, reloaded: true, errors: [] }) },
      engine: { listInstruments: () => [{ ref: { id: 'user:selftest-keys' }, group: 'My Samples' }] },
    },
  };
  const run = (body, args) => new AsyncFunction('window', 'setTimeout', ...Object.keys(args), body)(window,
    (fn) => setImmediate(fn), ...Object.values(args));
  const a = JSON.parse(await run(imp, { name: 'Selftest Keys', timeoutMs: 5000 }));
  assert.equal(a.scanOk, true);
  assert.equal(a.id, 'selftest-keys');
  assert.equal(a.final.state, 'done');
  assert.equal(a.final.format, 'm4a');
  const b = JSON.parse(await run(res, { ref: 'user:selftest-keys' }));
  assert.deepEqual(b, { count: 2, reloaded: true, errors: [], listed: true, group: 'My Samples' });
});
