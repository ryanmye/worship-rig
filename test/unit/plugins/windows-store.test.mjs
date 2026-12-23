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
import { execFile, spawnSync } from 'node:child_process';
import http from 'node:http';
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

test('the network on Windows: redirects, limits, a dropped line taken up again, cancel', {
  skip: skip || (process.platform === 'win32' ? false : 'WinHTTP: Windows only'), timeout: 120000,
}, async () => {
  const big = crypto.randomBytes(3 << 20);
  const sha = crypto.createHash('sha256').update(big).digest('hex');
  const seen = [];
  let drops = 1;
  const other = http.createServer((q, r) => { seen.push(`OTHER ${q.url}`); r.end('no'); });
  const srv = http.createServer((q, r) => {
    seen.push(`${q.url} ${q.headers.range || ''}`.trim());
    const send = (status, body, headers = {}) => { r.writeHead(status, { 'content-length': body.length, ...headers }); r.end(body); };
    if (q.url === '/plain') return send(200, Buffer.from(JSON.stringify({ agent: q.headers['user-agent'], cookie: q.headers.cookie || null })), { 'set-cookie': 'a=b', 'x-ratelimit-remaining': '59' });
    if (q.url === '/here') return send(302, Buffer.alloc(0), { location: '/plain' });
    if (q.url === '/away') return send(302, Buffer.alloc(0), { location: `http://127.0.0.1:${other.address().port}/x` });
    if (q.url === '/loop') return send(302, Buffer.alloc(0), { location: '/loop' });
    if (q.url === '/gone') return send(404, Buffer.from('x'));
    if (q.url === '/big') return send(200, big);
    if (q.url === '/slow') { r.writeHead(200, { 'content-length': 1 << 30 }); const t = setInterval(() => r.write(Buffer.alloc(1 << 16)), 20); q.on('close', () => clearInterval(t)); return undefined; }
    if (q.url === '/drops') {
      const m = /^bytes=(\d+)-$/.exec(q.headers.range || '');
      const from = m && q.headers['if-range'] === '"v1"' ? Number(m[1]) : 0;
      r.writeHead(from ? 206 : 200, { 'content-length': big.length - from, etag: '"v1"', ...(from ? { 'content-range': `bytes ${from}-${big.length - 1}/${big.length}` } : {}) });
      if (drops-- > 0) return r.write(big.subarray(from, from + (1 << 20)), () => setTimeout(() => r.destroy(), 100));
      return r.end(big.subarray(from));
    }
    return send(500, Buffer.alloc(0));
  });
  await Promise.all([srv, other].map((s) => new Promise((ok) => { s.listen(0, '127.0.0.1', ok); })));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const to = (n) => path.join(work, `got ü ${n}`);
    const file = path.join(work, 'net.json');
    fs.writeFileSync(file, JSON.stringify([
      { what: 'get', url: `${base}/plain` }, { what: 'get', url: `${base}/here` }, { what: 'get', url: `${base}/away` },
      { what: 'get', url: `${base}/loop` }, { what: 'get', url: `${base}/gone` }, { what: 'get', url: `${base}/big` },
      { what: 'file', url: `${base}/big`, to: to(1), max: big.length }, { what: 'file', url: `${base}/big`, to: to(2), max: big.length - 1 },
      { what: 'file', url: `${base}/drops`, to: to(3), max: big.length, retries: 2 }, { what: 'file', url: `${base}/gone`, to: to(4), max: 100, retries: 3 },
      { what: 'file', url: `${base}/away`, to: to(5), max: 100 }, { what: 'file', url: `${base}/slow`, to: to(6), max: 2 ** 30, cancelMs: 400 },
    ]));
    // the servers are in this process: it must not wait for the tool
    const got = JSON.parse(await new Promise((ok, no) => {
      execFile(TOOL, ['--net', file], { encoding: 'utf8', maxBuffer: 64 << 20 }, (e, o, err) => (e ? no(new Error(`${e.message}\n${err}`)) : ok(o)));
    }));
    assert.deepEqual(JSON.parse(got[0].body), { agent: 'store_tool', cookie: null });
    assert.equal(got[0].rate, '59');
    assert.equal(got[1].status, 200);
    assert.deepEqual(JSON.parse(got[1].body).cookie, null); // the first answer's cookie is not kept
    assert.match(got[2].why, /refused/);
    assert.match(got[3].why, /redirected too often/);
    assert.equal(got[4].status, 404);
    assert.match(got[5].why, /larger/);
    assert.deepEqual([got[6].why, got[6].sha], ['', sha]);
    assert.match(got[7].why, /larger/);
    assert.deepEqual([got[8].why, got[8].sha], ['', sha]);
    assert.ok(seen.some((s) => /^\/drops bytes=\d+-$/.test(s)), 'it went on where it stopped');
    assert.equal(got[9].why, 'HTTP 404');
    assert.match(got[10].why, /refused/);
    assert.equal(got[11].why, 'cancelled');
    assert.ok(!seen.some((s) => s.startsWith('OTHER')), 'the other server was never asked');
  } finally {
    srv.closeAllConnections();
    other.closeAllConnections();
    srv.close();
    other.close();
  }
});
