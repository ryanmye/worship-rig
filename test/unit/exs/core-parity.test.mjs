// N6a parity: the importer core gives the same plans, manifests, files, progress, logs and refusals as the 1.x
// importer.mjs (base 43620c13, recorded in parity-golden.json by parity-golden.mjs), whether it runs
//   - behind the new importer.mjs + CLI (the Node adapter, synchronous scan),
//   - over the Node adapter through the async driver and scopedAdapter() (the Electron worker's path), or
//   - over an in-memory asynchronous adapter through scopedAdapter() (what the native page does over Swift).
// The scoped runs also show the core never asks for anything outside its scope except the lookups the S7 checks
// exist to refuse. Synthetic libraries only (fake-library.mjs); converters are recording fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { impls, runScenarios, SCENARIOS } from './parity-scenarios.mjs';
import * as importer from '../../../tools/exs/importer.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const golden = JSON.parse(fs.readFileSync(path.join(here, 'parity-golden.json'), 'utf8')).scenarios;
const home = os.homedir();

function compare(name, out) {
  for (const s of SCENARIOS) {
    if (!(s.name in out)) continue;
    assert.deepEqual(JSON.parse(JSON.stringify(out[s.name])), golden[s.name], `${name}: scenario "${s.name}" differs from the 1.x importer`);
  }
}

/**
 * Out-of-scope requests the core may make, all of them refused lookups whose refusal IS the rule: realpath of an
 * output folder outside the home (checkOutDir / insideDir walk up to an allowed ancestor and answer "outside") and of
 * an .exs outside the library roots, or of a sample path stored in the .exs (underRoots answers false).
 */
const EXPECTED = [
  /^realpath \/(Library|Macintosh HD)\//, // the fixtures' stored sample paths (Apple's authoring machine): S7 refuses
  /^realpath <T>\/not-a-scan-root$/,
  /^realpath <T>\/Elsewhere\.exs$/,
  /^realpath <T>\/lib\/Sampler Instruments\/\.\.\/\.\.\/Elsewhere\.exs$/, // not normalized: refused lexically
  /^realpath <T>\/lib\/x\d+\.exs$/, // never asked: too-many is refused first (kept as documentation)
];
function checkViolations(name, violations) {
  for (const [scenario, list] of Object.entries(violations)) {
    const bad = list.filter((v) => !EXPECTED.some((re) => re.test(v)));
    assert.deepEqual(bad, [], `${name}: "${scenario}" stepped outside the importer scope`);
  }
}

test('importer.mjs + CLI (Node adapter, synchronous scan) = the 1.x importer on every scenario', { timeout: 240000 }, async () => {
  const impl = impls.realImpl({ name: 'importer.mjs', importer, cli: path.join(repo, 'tools/import-garageband.mjs'), repoRoot: repo });
  const { out } = await runScenarios(impl, { home });
  assert.deepEqual(Object.keys(out), SCENARIOS.map((s) => s.name));
  compare('importer.mjs', out);
});

test('core over the Node adapter, async driver, scoped = the 1.x importer', { timeout: 240000 }, async () => {
  const impl = impls.realImpl({ name: 'core+node', core: true, repoRoot: repo });
  const { out, violations } = await runScenarios(impl, { home });
  assert.deepEqual(Object.keys(out), SCENARIOS.filter((s) => !s.cli).map((s) => s.name));
  compare('core+node', out);
  checkViolations('core+node', violations);
});

test('core over an in-memory async adapter, scoped = the 1.x importer (nothing touches the disk)', { timeout: 240000 }, async () => {
  const impl = impls.memoryImpl({ repoRoot: repo, home });
  const { out, violations } = await runScenarios(impl, { home });
  assert.deepEqual(Object.keys(out), SCENARIOS.filter((s) => !s.nodeOnly).map((s) => s.name));
  compare('core+memory', out);
  checkViolations('core+memory', violations);
});
