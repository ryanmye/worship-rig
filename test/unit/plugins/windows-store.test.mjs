// The Windows app's plugin store (native/windows/src/plugins/store) against the same cases as the Mac's Swift
// (swift-unit.test.mjs): every manifest rule of the schema, the vectors with their codes and fields, and node:crypto's
// signatures over node's canonical JSON. RIG_STORE_TOOL is the built store_tool (ctest unit.win-store-vectors);
// RIG_PLUGIN_UNIT, the Mac's plugin-unit (tools/plugins/swift-unit.sh --out): then every answer is compared too.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
const TOOL = process.env.RIG_STORE_TOOL;
const skip = TOOL ? false : 'needs RIG_STORE_TOOL (the Windows app\'s store_tool)';
const json = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-win-store-'));
after(() => fs.rmSync(work, { recursive: true, force: true }));

function ask(tool, what, value) {
  const file = path.join(process.env.RIG_KEEP || work, 'ask.json');
  fs.writeFileSync(file, JSON.stringify(value));
  const r = spawnSync(tool, [what, file], { encoding: 'utf8', maxBuffer: 256 << 20 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('manifests: valid ones pass, every generated rule case and vector is refused as on the Mac', { skip }, () => {
  const schema = json('native/docs/plugin-api/manifest.schema.json');
  const validate = compile(schema);
  const examples = fs.readdirSync(path.join(root, 'test/unit/plugins/lib/examples'))
    .map((f) => json(`test/unit/plugins/lib/examples/${f}`));
  const vec = json('native/apple/tests/plugins/manifest-vectors.json');
  const cases = [];
  for (const doc of [...Object.values(MANIFESTS), ...examples, ...Object.values(vec.bases)]) {
    cases.push({ rig: '9.0.0', doc, ok: true, rule: 'valid' });
    for (const c of ruleCases(schema, validate, doc)) cases.push({ rig: '9.0.0', doc: c.doc, ok: false, rule: c.rule });
  }
  for (const c of vec.cases) {
    cases.push({ rig: vec.rigVersion, doc: applyCase(vec.bases[c.base], c), ok: c.expect === 'ok', want: c.expect, rule: c.name });
  }
  const got = ask(TOOL, '--classify', cases.map(({ rig, doc }) => ({ rig, doc })));
  const wrong = [];
  cases.forEach((c, i) => {
    const g = got[i];
    if (g.ok !== c.ok) wrong.push(`${c.rule}: ${g.ok ? 'accepted' : `refused (${g.message})`}`);
    else if (c.want?.code && (g.code !== c.want.code || g.field !== c.want.field)) {
      wrong.push(`${c.rule}: ${g.code} ${g.field}, not ${c.want.code} ${c.want.field}`);
    }
  });
  assert.deepEqual(wrong, [], `${wrong.length} of ${cases.length} disagree`);
  assert.ok(cases.length > 500, `${cases.length} cases`);
  if (process.env.RIG_PLUGIN_UNIT) {
    const mac = ask(process.env.RIG_PLUGIN_UNIT, '--classify', cases.map(({ rig, doc }) => ({ rig, doc })));
    const differ = [];
    mac.forEach((m, i) => {
      const g = got[i];
      if (!m.ok && (m.code !== g.code || m.field !== g.field || (m.field ? `${m.field}: ` : '') + m.message !== g.message)) {
        differ.push(`${cases[i].rule}: Mac ${m.field}: ${m.message} | here ${g.message}`);
      }
    });
    console.log(`${cases.length} manifests: ${differ.length} answers differ from the Mac's`);
    assert.deepEqual(differ.slice(0, 40), []);
  }
});

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

test('node:crypto\'s signatures over node\'s canonical JSON, byte for byte', { skip }, () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  const sign = (t) => crypto.sign(null, Buffer.from(t, 'utf8'), privateKey).toString('base64');
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const values = [
    { b: 1, a: [true, false, null, 'x"\\\n\u0001\té/ '], c: { z: 2, y: {} } },
    { '｡': 1, '\u{1F600}': 2, B: 3, a: 4 },
    { s: 'a/b', n: -7, big: 9007199254740991, e: [], o: {} },
    { text: 'café — ✓ "q" \u0000 \u007f   \b\f' },
    Object.fromEntries(Array.from({ length: 200 }, (_, i) => [crypto.randomBytes(1 + (i % 9)).toString('base64'), i])),
  ];
  const files = { 'manifest.json': sha('m'), 'lib/x.js': sha('x') };
  const cat = { seq: 7, generated: new Date(0).toISOString(), keyId: 'test-node',
    plugins: [{ id: 'org.example.n', name: 'N', version: '1.2.3', minRig: '2.1.0', description: 'a / b',
      kind: 'integration', zip: { url: 'http://127.0.0.1:1/n.zip', sha256: sha('z'), size: 10 } }],
    revoked: [{ id: 'org.example.old', versions: ['0.1.0'] }] };
  const got = ask(TOOL, '--sign-vectors', { keyId: 'test-node', pub,
    vectors: values.map((value) => ({ value, sig: sign(canonical(value)) })),
    signature: JSON.stringify({ alg: 'ed25519', keyId: 'test-node', files,
      sig: sign(canonical({ id: 'org.example.n', version: '1.2.3', files })) }),
    sigId: 'org.example.n', sigVersion: '1.2.3', catalogue: JSON.stringify({ ...cat, sig: sign(canonical(cat)) }, null, 2) });
  assert.equal(got.key, true);
  got.vectors.forEach((g, i) => {
    assert.equal(g.canonical, canonical(values[i]));
    assert.equal(g.valid, true, `vector ${i}`);
  });
  assert.equal(got.signature, '');
  assert.equal(got.catalogue, '');
});
