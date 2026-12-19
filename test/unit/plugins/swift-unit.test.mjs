// Lane PL2: the plugin host's pure Swift (RigPluginManifest / Policy / Files / Store) with its unit tests
// (native/apple/tests/plugins/main.swift, compiled by tools/plugins/swift-unit.sh with swiftc alone), then PL1's
// schema rule cases through the Swift parser: every valid PL1 document is accepted and every document schema-lite
// generates to break one rule (test/unit/plugins/lib/rule-cases.mjs, PL1's) is refused. Mac only (swiftc); skipped
// elsewhere. About 30 s on the mini (one swiftc, -Onone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile } from '../../../tools/plugins/schema-lite.mjs';
import { ruleCases } from './lib/rule-cases.mjs';
import { MANIFESTS } from './lib/fixtures.mjs';
import { applyCase } from './lib/vectors.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;
const skip = hasSwift ? false : 'needs swiftc (macOS)';
const json = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
let out = null;

test('swift unit: manifest vectors, policy, session, files, store', { skip, timeout: 300000 }, () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-plugin-unit-'));
  const r = spawnSync('bash', [path.join(root, 'tools/plugins/swift-unit.sh'), '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /^ok \d+/m);
});

test('swift parser vs PL1 schema: valid documents pass, every generated rule case is refused', { skip }, () => {
  assert.ok(out && fs.existsSync(path.join(out, 'plugin-unit')), 'the unit binary (previous test)');
  const schema = json('native/docs/plugin-api/manifest.schema.json');
  const validate = compile(schema);
  const examples = fs.readdirSync(path.join(root, 'test/unit/plugins/lib/examples'))
    .map((f) => json(`test/unit/plugins/lib/examples/${f}`));
  const vec = json('native/apple/tests/plugins/manifest-vectors.json');
  const bases = Object.values(vec.bases);
  // the host's own rules would refuse some valid documents for reasons the schema can't see; rig 9.0.0 keeps minRig
  // out of it, and each valid document is first checked to be one the host accepts
  const valid = [...Object.values(MANIFESTS), ...examples, ...bases];
  const cases = [];
  for (const doc of valid) {
    cases.push({ rig: '9.0.0', doc, want: true, rule: 'valid' });
    for (const c of ruleCases(schema, validate, doc)) {
      cases.push({ rig: '9.0.0', doc: c.doc, want: false, rule: c.rule });
    }
  }
  for (const c of vec.cases.filter((x) => x.expect !== 'ok' && !x.host)) {
    cases.push({ rig: vec.rigVersion, doc: applyCase(vec.bases[c.base], c), want: false, rule: c.name });
  }
  const file = path.join(out, 'cases.json');
  fs.writeFileSync(file, JSON.stringify(cases.map(({ rig, doc }) => ({ rig, doc }))));
  const r = spawnSync(path.join(out, 'plugin-unit'), ['--classify', file], { encoding: 'utf8', maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.equal(got.length, cases.length);
  const wrong = [];
  cases.forEach((c, i) => {
    if (got[i].ok !== c.want) wrong.push(`${c.rule}: host ${got[i].ok ? 'accepted' : `refused (${got[i].message})`}`);
  });
  assert.deepEqual(wrong, [], `${wrong.length} of ${cases.length} disagree`);
  assert.ok(cases.length > 300, `${cases.length} cases`);
  fs.rmSync(out, { recursive: true, force: true });
});
