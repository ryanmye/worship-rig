// HALFMEM: the per-instrument manifest field `"storage": "int16"` (CONTRACT_CHANGES "## HALFMEM"). The native core keeps
// such an instrument's decoded samples as int16 (half the sample cache); absent or "float32" is today's float32.
// - tools/exs/validate-pack.mjs accepts "int16" / "float32" and flags any other value;
// - server.js scanUserSamples passes the field through to the merged My Samples manifest (rig_hostkit's port is
//   checked in native/core/tests/hostkit/test_samples.cpp "HALFMEM: ...");
// - the web engine (app/js/engine, frozen, retired at 2.0 per D59) ignores it without an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checkManifest } from '../../../tools/exs/validate-pack.mjs';
import { normalizeManifest } from '../../../app/js/engine/sampler.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const server = createRequire(import.meta.url)(path.join(repo, 'server.js'));

const entry = (extra = {}) => ({
  id: 'sk-test-grand',
  name: 'Test Grand (converted)',
  category: 'piano',
  ext: 'm4a',
  layers: [{ vel: [0, 127], dir: 'v0-127', notes: ['A0', 'C4'] }],
  release: 0.12,
  gainTrim: 0,
  license: 'personal-use',
  source: 'test',
  attribution: 'test only',
  maxSec: 30,
  ...extra,
});

test('validator: storage "int16" and "float32" pass; absent passes', () => {
  assert.deepEqual(checkManifest({ instruments: [entry({ storage: 'int16' })] }), []);
  assert.deepEqual(checkManifest({ instruments: [entry({ storage: 'float32' })] }), []);
  assert.deepEqual(checkManifest({ instruments: [entry()] }), []);
});

test('validator: any other storage value is flagged', () => {
  for (const storage of ['INT16', 'int8', 'f32', '', 16, null, false, ['int16']]) {
    const errs = checkManifest({ instruments: [entry({ storage })] });
    assert.equal(errs.length, 1, `storage ${JSON.stringify(storage)}: ${errs}`);
    assert.match(errs[0], /"storage" must be "int16" or "float32"/);
  }
});

test('server.js passes storage through to the merged manifest', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'halfmem-')));
  try {
    for (const [slug, storage] of [['sk-half', 'int16'], ['sk-full', 'float32'], ['sk-plain', undefined]]) {
      fs.mkdirSync(path.join(root, slug));
      const inst = entry({ id: slug, storage });
      fs.writeFileSync(path.join(root, slug, 'manifest.json'), JSON.stringify({ instruments: [inst] }));
    }
    const s = await server.scanUserSamples([root], 'tok');
    assert.deepEqual(s.errors, []);
    const by = Object.fromEntries(s.instruments.map((i) => [i.id, i]));
    assert.equal(by['sk-half'].storage, 'int16');
    assert.equal(by['sk-full'].storage, 'float32');
    assert.ok(!('storage' in by['sk-plain']));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the web engine ignores storage (no error, same definition as without it)', () => {
  const url = 'http://h/user-samples/t/sk-test-grand/manifest.json';
  const warns = [];
  const warn = (w) => warns.push(w);
  const [a] = normalizeManifest({ instruments: [entry({ storage: 'int16' })] }, url, { idPrefix: 'user:', warn });
  const [b] = normalizeManifest({ instruments: [entry({ storage: 'bogus' })] }, url, { idPrefix: 'user:', warn });
  const [c] = normalizeManifest({ instruments: [entry()] }, url, { idPrefix: 'user:', warn });
  assert.deepEqual(a, c);
  assert.deepEqual(b, c);
  assert.deepEqual(warns, []);
});
