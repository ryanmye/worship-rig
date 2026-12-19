// CONVFIX: server.js's My Samples scans (scanUserSamples, and listPackDirs under scanUserPatches) read every pack of
// a ~900-pack Sunday Keys conversion (the cap was 500, so the packs sorted after the 500th were dropped without a
// word, and a patch pack sorted after them too); past USER_PACKS_MAX they stop with one error line. rig_hostkit's
// port is checked in native/core/tests/hostkit/test_samples.cpp and by samples-parity / parity (corpus 'caps').
// Tiny manifests only: the scan does not open audio files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const server = createRequire(import.meta.url)(path.join(repo, 'server.js'));

/** A temp root with `n` converted-style packs sk-0000.. (one instrument each) plus a song pack 'zz-songs'. */
function makeRoot(n) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'convfix-packs-')));
  for (let i = 0; i < n; i++) {
    const slug = `sk-${String(i).padStart(4, '0')}`;
    fs.mkdirSync(path.join(root, slug));
    const inst = { id: slug, name: slug, category: 'pad', ext: 'm4a', maxSec: 30, license: 'personal-use',
      layers: [{ vel: [0, 127], dir: 'v0-127', notes: ['C4'] }] };
    fs.writeFileSync(path.join(root, slug, 'manifest.json'), JSON.stringify({ instruments: [inst] }));
  }
  const song = { app: 'worship-rig', kind: 'song', song: { name: 'After The Packs', slots: [] } };
  fs.mkdirSync(path.join(root, 'zz-songs', 'songs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'zz-songs', 'songs', 'a.json'), JSON.stringify(song));
  return root;
}

test('900 converted packs: every instrument is listed, no error; a song pack sorted after them is read', async () => {
  const root = makeRoot(900);
  try {
    const s = await server.scanUserSamples([root], 'tok');
    assert.equal(s.instruments.length, 900);
    assert.equal(s.packs.size, 900);
    assert.equal(s.instruments.at(-1).id, 'sk-0899');
    assert.equal(s.instruments.at(-1).maxSec, 30, 'maxSec travels to the engine');
    assert.deepEqual(s.errors, []);
    const p = await server.scanUserPatches([root]);
    assert.deepEqual(p.packs.map((x) => x.slug).filter((x) => x === 'zz-songs'), ['zz-songs']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('past USER_PACKS_MAX the scans stop with one error line naming the first folder not read', async () => {
  const max = server.USER_PACKS_MAX;
  assert.ok(Number.isInteger(max) && max >= 1000, `USER_PACKS_MAX ${max}`);
  const root = makeRoot(max + 3);
  try {
    const s = await server.scanUserSamples([root, root], 'tok');
    assert.equal(s.packs.size, max);
    const first = `sk-${String(max).padStart(4, '0')}`;
    const line = `${path.join(root, first)}: more than ${max} packs in My Samples; this folder and the ones after it `
      + 'were not read';
    assert.deepEqual(s.errors, [line], 'once, although a second root follows');
    const p = await server.scanUserPatches([root]);
    assert.ok(p.errors.includes(line), JSON.stringify(p.errors.slice(0, 3)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
