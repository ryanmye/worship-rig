// N6a: record the parity golden (test/unit/exs/parity-golden.json) from the 1.x importer, before the core existed:
//   git archive 43620c13 tools package.json | tar -x -C <dir>
//   node test/unit/exs/parity-golden.mjs <dir>
// <dir> holds the base's tools/exs/importer.mjs and tools/import-garageband.mjs; its root stands in for the repo root
// (checkOutDir's <repo>/app rule). Only the synthetic fake-library.mjs content is used; nothing Apple is involved.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { impls, runScenarios } from './parity-scenarios.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const base = path.resolve(process.argv[2] || '');
const importerFile = path.join(base, 'tools/exs/importer.mjs');
if (!fs.existsSync(importerFile)) {
  console.error('usage: node test/unit/exs/parity-golden.mjs <dir with the base tools/>');
  process.exit(2);
}
const importer = await import(importerFile);
const impl = impls.realImpl({ name: 'base importer.mjs', importer, cli: path.join(base, 'tools/import-garageband.mjs'), repoRoot: base });
const { out } = await runScenarios(impl, { home: os.homedir() });
const file = path.join(here, 'parity-golden.json');
fs.writeFileSync(file, JSON.stringify({ base: process.env.PARITY_BASE || '43620c13', scenarios: out }, null, 1) + '\n');
console.log(`wrote ${file} (${fs.statSync(file).size} bytes): ${Object.keys(out).join(', ')}`);
