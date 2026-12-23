// Lane PL2: the host's manifest rules against PL1's schema (worship-rig-plugins 44cbddd spec/manifest.schema.json,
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

// the copies are PL1's at 44cbddd (review round 2; schema-lite and fixtures are unchanged since 92cf504), byte for
// byte: a re-copy changes these on purpose (and LANE.md's commit note). 2.2: the two schemas are the SDK's
// api-1.1 9ba2f49 copies (API 1.1: play, panel, settings.set, setlist); 2.3: api-1.2-sounds' (API 1.2: window, sounds);
// 2.4: api-1.3-fade's (API 1.3: play.notes fade, play.level); 2.5: api-1.4's (API 1.4: songs, instruments.find,
// play.spots, spot, pos, surround.set); 2.6: messages is rigbuild/26/menubar-sdk.patch's (API 1.5: mini on a panel item);
// 2.8: both are rigbuild/28/lean-sdk.patch's (API 1.6: 160 sounds, 48 options, a song's halfMemory and reach),
// then rigbuild/28/plugsounds-sdk.patch's (soundPack, 320 sounds)
const PINNED = {
  'native/docs/plugin-api/manifest.schema.json': 'a21c7c071ee1d02d1a7320b183f728ed8680719b2d2e1652337279ff86029933',
  'native/docs/plugin-api/messages.schema.json': 'db2e584db94d48f2f88dc851ee32fe93ccb92facd2e637f9d72c034309b2c955',
  'tools/plugins/schema-lite.mjs': '8bdb657def1edd96e031b18455bbe1ec36b589dced76838ea57bef745462642d',
  'test/unit/plugins/lib/fixtures.mjs': 'e4a23fb55b167b6e93d41f65a5926e1d701d50463b0ba6ca426fd6311a850f8d',
};

test('the PL1 copies are the 44cbddd files', () => {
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
