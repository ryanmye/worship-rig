// CONVFIX: tools/exs/validate-pack.mjs checkManifest (the My Samples pack validator, `import-garageband --validate`)
// accepts every per-instrument key the engines honour (sampler.js normalizeManifest; native/core samples/manifest.cpp):
// `maxSec` (sustain decode cap, BACKLOG "Pack validator maxSec") and `undampedFrom` (round2-engine M1) are optional,
// and a bad value is still flagged. Pure: no ffprobe, no audio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkManifest } from '../../../tools/exs/validate-pack.mjs';
import { normalizeManifest } from '../../../app/js/engine/sampler.js';

/** A converted pack's entry as the Sunday Keys trial wrote it (3 velocity layers, flats, m4a, personal-use). */
const entry = (extra = {}) => ({
  id: 'sk-test-grand',
  name: 'Test Grand (converted)',
  category: 'piano',
  ext: 'm4a',
  layers: [
    { vel: [0, 59], dir: 'v0-59', notes: ['A0', 'Ab1', 'Gb2', 'Bb7'] },
    { vel: [60, 89], dir: 'v60-89', notes: ['A0', 'Ab1', 'Gb2', 'Bb7'] },
    { vel: [90, 127], dir: 'v90-127', notes: ['A0', 'Ab1', 'Gb2', 'Bb7'] },
  ],
  release: 0.12,
  gainTrim: 0,
  license: 'personal-use',
  source: 'test',
  attribution: 'test only',
  ...extra,
});

test('a pack with maxSec 20 / 30 / 60 passes, as the engines play it', () => {
  for (const maxSec of [20, 30, 60]) {
    const m = { instruments: [entry({ maxSec })] };
    assert.deepEqual(checkManifest(m), [], `maxSec ${maxSec}`);
    const [def] = normalizeManifest(m, 'http://h/user-samples/t/sk-test-grand/manifest.json', { idPrefix: 'user:' });
    assert.equal(def.decodeOpts.maxSec, maxSec, 'the web engine honours it');
  }
  // null / false = the legacy 10 s / 16 s rule (normalizeManifest), also valid
  assert.deepEqual(checkManifest({ instruments: [entry({ maxSec: null })] }), []);
  assert.deepEqual(checkManifest({ instruments: [entry({ maxSec: false })] }), []);
});

test('a pack with undampedFrom passes (an explicit number or null)', () => {
  assert.deepEqual(checkManifest({ instruments: [entry({ undampedFrom: 90 })] }), []);
  assert.deepEqual(checkManifest({ instruments: [entry({ undampedFrom: null })] }), []);
});

test('a bad maxSec / undampedFrom is still flagged; an unknown key still is', () => {
  for (const maxSec of ['30', 0, -5, 0.5, 61, Infinity, [30]]) {
    const errs = checkManifest({ instruments: [entry({ maxSec })] });
    assert.equal(errs.length, 1, `maxSec ${JSON.stringify(maxSec)}: ${errs}`);
    assert.match(errs[0], /maxSec/);
  }
  for (const undampedFrom of ['90', -1, 129, 60.5]) {
    const errs = checkManifest({ instruments: [entry({ undampedFrom })] });
    assert.equal(errs.length, 1, `undampedFrom ${JSON.stringify(undampedFrom)}: ${errs}`);
    assert.match(errs[0], /undampedFrom/);
  }
  const errs = checkManifest({ instruments: [entry({ maxSecs: 30 })] });
  assert.deepEqual(errs, ['sk-test-grand: key "maxSecs" is not in app/samples/manifest.json\'s schema']);
});
