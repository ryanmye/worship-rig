// Lane PL2: the host's manifest rules against PL1's schema (worship-rig-plugins 1fe7804d spec/manifest.schema.json,
// copied to native/docs/plugin-api/). Pure JS, runs everywhere: every case of the Swift vectors
// (native/apple/tests/plugins/manifest-vectors.json) must agree with the schema, except the host's own rules
// (`host: true`: schema-valid, refused by the host) and PL1 review S1's prototype names (`schemaBug`). The other
// direction, the schema's generated rule cases through the Swift parser, is swift-unit.test.mjs (Mac only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compile } from '../../../tools/plugins/schema-lite.mjs';
import { MANIFESTS, MESSAGES } from './lib/fixtures.mjs';
import { applyCase } from './lib/vectors.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p));
const json = (p) => JSON.parse(read(p).toString('utf8'));
const manifestSchema = json('native/docs/plugin-api/manifest.schema.json');
const messagesSchema = json('native/docs/plugin-api/messages.schema.json');
const vectors = json('native/apple/tests/plugins/manifest-vectors.json');

// the copies are PL1's at 1fe7804d, byte for byte: a re-copy changes these on purpose (and LANE.md's commit note)
const PINNED = {
  'native/docs/plugin-api/manifest.schema.json': 'b66757cc0d93b169a5d0fd6298b23b6a38f99ae066d61ab8d2323ad7fed552ff',
  'native/docs/plugin-api/messages.schema.json': '55dcf13645b1f793d0fa24a383f4cd79c441d18143f34101cce216114c757843',
  'tools/plugins/schema-lite.mjs': '9f0a4d0ea3ecad8ec14daf98fd64befa4cdf502308f6ce5898eb61c1e7f79bdf',
  'test/unit/plugins/lib/fixtures.mjs': '3608f65395507fb27777c24ef5f89481b08f8e24122bf1421516717bd3a96673',
};

test('the PL1 copies are the 1fe7804d files', () => {
  for (const [p, sha] of Object.entries(PINNED)) {
    assert.equal(crypto.createHash('sha256').update(read(p)).digest('hex'), sha, p);
  }
});

test('PL1 fixtures and examples are valid under the copied schemas', () => {
  const vm = compile(manifestSchema);
  const examples = fs.readdirSync(path.join(root, 'test/unit/plugins/lib/examples'))
    .map((f) => json(`test/unit/plugins/lib/examples/${f}`));
  for (const m of [...Object.values(MANIFESTS), ...examples]) assert.equal(vm(m).valid, true, m.id);
  const vmsg = compile(messagesSchema);
  for (const m of MESSAGES) assert.equal(vmsg(m).valid, true, JSON.stringify(m));
});

test('every host vector agrees with the schema, but for the host\'s own rules', () => {
  const vm = compile(manifestSchema);
  let n = 0;
  for (const c of vectors.cases) {
    const doc = applyCase(vectors.bases[c.base], c);
    const schemaOk = vm(doc).valid;
    const hostOk = c.expect === 'ok';
    if (c.schemaBug) {
      assert.equal(schemaOk, true, `${c.name}: the copy no longer has PL1 review ${c.schemaBug}: drop the flag`);
      assert.equal(hostOk, false, `${c.name}: the host refuses it`);
    } else if (c.host) {
      assert.equal(hostOk, false, `${c.name}: a host rule is a refusal`);
      assert.equal(schemaOk, true, `${c.name}: marked host but the schema refuses it too`);
    } else {
      assert.equal(schemaOk, hostOk, `${c.name}: schema ${schemaOk}, host vector ${hostOk}`);
    }
    n += 1;
  }
  assert.ok(n > 100, `${n} vectors`);
});
