// Lane PL2: the plugin host's pure Swift (RigPluginManifest / Policy / Files / Store) with its unit tests
// (native/apple/tests/plugins/main.swift, compiled by tools/plugins/swift-unit.sh with swiftc alone), then PL1's
// schema rule cases through the Swift parser: every valid PL1 document is accepted and every document schema-lite
// generates to break one rule (test/unit/plugins/lib/rule-cases.mjs, PL1's) is refused. Mac only (swiftc); skipped
// elsewhere. About 30 s on the mini (one swiftc, -Onone).
// Lane PLUGINS21 (2.1): node:crypto signs with throwaway Ed25519 keys made here (never the real ones) and the Swift
// side checks them (`--sign-vectors`: the same canonical bytes, valid signatures, a SIGNATURE.json and a catalogue);
// then the real plugins/setflow is signed, zipped and served with a signed catalogue from a local HTTP server, and
// `--catalog-e2e` runs the app's whole pipeline against it (and against a wrong zip and a redirect off the origin).
// Lane DELTA (2.14.1, D114): `--delta` downloads against servers that give parts, don't, lie, change or drop the line.
// Lane CATALOG (2.2, D69): the same pipeline on a catalogue whose entry has `newer`, as Rig 2.1.2 and as Rig 2.2.0.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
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
});

after(() => {
  if (out) fs.rmSync(out, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------------------ PLUGINS21

/** api.md §16's canonical JSON as the tools write it: JSON.stringify with every object's keys sorted. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** A throwaway Ed25519 key pair: {pub (raw 32 bytes, base64), sign(text) → base64}. */
function throwawayKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  return { pub, sign: (text) => crypto.sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64') };
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** SIGNATURE.json for every file under `dir` (relative paths), signed as `keyId`. */
function signFolder(dir, id, version, key, keyId) {
  const files = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (r !== 'SIGNATURE.json') files[r] = sha256(fs.readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  const sig = key.sign(canonical({ id, version, files }));
  fs.writeFileSync(path.join(dir, 'SIGNATURE.json'), JSON.stringify({ alg: 'ed25519', keyId, files, sig }, null, 2));
  return files;
}

function signCatalogue(doc, key) {
  return JSON.stringify({ ...doc, sig: key.sign(canonical(doc)) }, null, 2);
}

test('PLUGINS21: node:crypto signatures over node\'s canonical JSON verify in Swift, byte for byte', { skip }, () => {
  assert.ok(out && fs.existsSync(path.join(out, 'plugin-unit')), 'the unit binary (first test)');
  const key = throwawayKey();
  const values = [
    { b: 1, a: [true, false, null, 'x"\\\n\u0001\té/\u2028'], c: { z: 2, y: {} } },
    { '\uFF61': 1, '\u{1F600}': 2, B: 3, a: 4 }, // UTF-16 order: the emoji (D83D…) before U+FF61
    { s: 'a/b', n: -7, big: 9007199254740991, e: [], o: {} },
    { text: 'café — ✓ "q" \u0000 \u007f \u2029' },
  ];
  const vectors = values.map((value) => ({ value, sig: key.sign(canonical(value)) }));
  const files = { 'manifest.json': sha256('m'), 'lib/x.js': sha256('x') };
  const signature = JSON.stringify({ alg: 'ed25519', keyId: 'test-node', files,
    sig: key.sign(canonical({ id: 'org.example.n', version: '1.2.3', files })) });
  const catalogue = signCatalogue({ seq: 7, generated: new Date(0).toISOString(), keyId: 'test-node',
    plugins: [{ id: 'org.example.n', name: 'N', version: '1.2.3', minRig: '2.1.0', description: 'a / b',
      kind: 'integration', zip: { url: 'http://127.0.0.1:1/n.zip', sha256: sha256('z'), size: 10 } }],
    revoked: [{ id: 'org.example.old', versions: ['0.1.0'] }] }, key);
  const file = path.join(out, 'sign-vectors.json');
  fs.writeFileSync(file, JSON.stringify({ keyId: 'test-node', pub: key.pub, vectors, signature,
    sigId: 'org.example.n', sigVersion: '1.2.3', catalogue }));
  const r = spawnSync(path.join(out, 'plugin-unit'), ['--sign-vectors', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  got.vectors.forEach((g, i) => {
    assert.equal(g.canonical, canonical(values[i]), `vector ${i}: the same canonical bytes`);
    assert.equal(g.valid, true, `vector ${i}: the signature verifies`);
  });
  assert.equal(got.signature, 'ok');
  assert.deepEqual(got.catalogue, { seq: 7, ids: ['org.example.n'] });
});

test('PLUGINS21 e2e: the real plugins/setflow, signed with a throwaway key, installs from a local signed catalogue',
  { skip, timeout: 180000 }, async () => {
    assert.ok(out && fs.existsSync(path.join(out, 'plugin-unit')), 'the unit binary (first test)');
    const work = fs.mkdtempSync(path.join(out, 'e2e-'));
    const pkg = path.join(work, 'setflow');
    fs.cpSync(path.join(root, 'plugins/setflow'), pkg, { recursive: true,
      filter: (src) => !path.basename(src).startsWith('.') });
    const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'manifest.json'), 'utf8'));
    const key = throwawayKey();
    const files = signFolder(pkg, manifest.id, manifest.version, key, 'test-e2e');
    const zip = path.join(work, `${manifest.id}-${manifest.version}.zip`);
    const z = spawnSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', pkg, zip]);
    assert.equal(z.status, 0, String(z.stderr));
    const zipBytes = fs.readFileSync(zip);
    let mode = 'good';
    const server = http.createServer((req, res) => {
      if (req.url === '/plugins/index.json') {
        res.setHeader('content-type', 'application/json');
        return res.end(catalogue);
      }
      if (req.url === `/dl/${path.basename(zip)}`) {
        if (mode === 'redirect') {
          res.writeHead(302, { location: `http://localhost:${port}/dl/${path.basename(zip)}` });
          return res.end();
        }
        const body = Buffer.from(zipBytes);
        if (mode === 'wrong') body[100] ^= 0xff; // one byte changed, the same size: only the SHA-256 can tell
        res.setHeader('content-length', body.length);
        return res.end(body);
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const catalogue = signCatalogue({ seq: 1, generated: new Date().toISOString(), keyId: 'test-e2e',
      plugins: [{ id: manifest.id, name: manifest.name, version: manifest.version, minRig: manifest.minRig,
        description: manifest.description, kind: manifest.kind,
        zip: { url: `http://127.0.0.1:${port}/dl/${path.basename(zip)}`, sha256: sha256(zipBytes),
          size: zipBytes.length },
        permissionsSummary: ['Connect to SetFlow on your local network'] }], revoked: [] }, key);
    // the Rig version the install runs as: the one the plugin needs (SetFlow 1.1: 2.2.0, API 1.1 with a panel), at
    // least 2.1.0 (catalogue installs came in 2.1)
    const newer = (a, b) => (a.split('.').map(Number).reduce((d, x, i) => d || x - b.split('.').map(Number)[i], 0) > 0
      ? a : b);
    const rigVersion = newer(manifest.minRig, '2.1.0');
    const run = (name) => new Promise((resolve) => {
      const scratch = path.join(work, name);
      fs.mkdirSync(scratch);
      execFile(path.join(out, 'plugin-unit'), ['--catalog-e2e', `http://127.0.0.1:${port}/plugins/index.json`,
        `test-e2e:${key.pub}`, `http://127.0.0.1:${port}/dl`, scratch, rigVersion, manifest.id], { encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ err, stdout, stderr }));
    });
    try {
      const good = await run('good');
      assert.equal(good.err, null, good.stderr);
      const r = JSON.parse(good.stdout);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.id, 'com.ryanmye.setflow');
      assert.equal(r.version, manifest.version);
      assert.equal(r.signed, true);
      assert.equal(r.keyId, 'test-e2e');
      assert.equal(r.enabled, false, 'installed disabled: the permission sheet enables it');
      assert.equal(r.entryServes, true, 'main.js served (its hash checked)');
      assert.deepEqual(r.files, Object.keys(files).sort());
      assert.deepEqual(r.offers202, ['needs-rig'], `minRig ${manifest.minRig} is greyed out in 2.0.2`);
      assert.deepEqual(r.offers, ['install']);
      mode = 'wrong';
      const wrong = JSON.parse((await run('wrong')).stdout);
      assert.equal(wrong.ok, false);
      assert.match(wrong.error, /checksum/);
      mode = 'redirect';
      const redir = JSON.parse((await run('redirect')).stdout);
      assert.equal(redir.ok, false);
      assert.match(redir.error, /download/, 'a redirect off the allowed origin is not followed');
    } finally {
      server.close();
    }
  });

test('CATALOG e2e: an entry with `newer` installs each Rig its own release', { skip, timeout: 180000 }, async () => {
  assert.ok(out && fs.existsSync(path.join(out, 'plugin-unit')), 'the unit binary (first test)');
  const work = fs.mkdtempSync(path.join(out, 'newer-'));
  const key = throwawayKey();
  const id = 'org.example.two';
  const zips = {};
  const release = (version, minRig) => {
    const dir = path.join(work, version);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ api: '1.0', id, name: 'Two', version, minRig,
      author: 'a', kind: 'integration', entry: 'main.js', license: 'MIT', permissions: { notify: true },
      integration: {} }));
    fs.writeFileSync(path.join(dir, 'main.js'), `export const v = '${version}';\n`);
    signFolder(dir, id, version, key, 'test-newer');
    const zip = path.join(work, `${id}-${version}.zip`);
    const z = spawnSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', dir, zip]);
    assert.equal(z.status, 0, String(z.stderr));
    zips[`/dl/${path.basename(zip)}`] = fs.readFileSync(zip);
    return { version, minRig, zip: { url: `http://127.0.0.1:${port}/dl/${path.basename(zip)}`,
      sha256: sha256(fs.readFileSync(zip)), size: fs.statSync(zip).size } };
  };
  let catalogue = '';
  const server = http.createServer((req, res) => {
    const body = req.url === '/index.json' ? catalogue : zips[req.url];
    res.statusCode = body ? 200 : 404;
    res.end(body || '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const top = release('1.0.1', '2.1.0');
    const newer = [release('1.1.0', '2.2.0')];
    catalogue = signCatalogue({ seq: 3, generated: new Date(0).toISOString(), keyId: 'test-newer',
      plugins: [{ id, name: 'Two', description: '', kind: 'integration', ...top, newer }], revoked: [] }, key);
    for (const [rig, want] of [['2.1.2', '1.0.1'], ['2.2.0', '1.1.0']]) {
      const scratch = path.join(work, `rig-${rig}`);
      fs.mkdirSync(scratch);
      const stdout = await new Promise((resolve, reject) => {
        execFile(path.join(out, 'plugin-unit'), ['--catalog-e2e', `http://127.0.0.1:${port}/index.json`,
          `test-newer:${key.pub}`, `http://127.0.0.1:${port}/dl`, scratch, rig, id], { encoding: 'utf8' },
        (err, so, se) => (err ? reject(new Error(se)) : resolve(so)));
      });
      const r = JSON.parse(stdout);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.version, want, `Rig ${rig} installs ${want}`);
      assert.deepEqual(r.offers, ['install']);
      assert.deepEqual(r.offers202, ['needs-rig']);
    }
  } finally {
    server.close();
  }
});

// ------------------------------------------------------------------------------------------------ DELTA

/** An HTTP server for one zip at /p.zip; `mode` says how it behaves, `sent` how many bytes of the zip went out. */
async function zipServer(zip) {
  const s = { mode: 'range', etag: '"one"', sent: 0, asks: [], n: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/away.zip') {
      res.writeHead(302, { location: '/p.zip?signed' });
      return res.end();
    }
    s.n += 1;
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    s.asks.push(`${req.url} ${req.headers.range || 'whole'}`);
    const send = (status, headers, body) => {
      s.sent += body.length;
      res.writeHead(status, { 'content-length': body.length, ...headers });
      res.end(body);
    };
    if (s.mode === 'expires' && req.url === '/p.zip?signed' && s.n === 3) return send(403, {}, Buffer.alloc(0));
    if (s.mode === 'busy' && s.n === 2) return send(503, {}, Buffer.alloc(0));
    if (s.mode === 'gone') return send(404, {}, Buffer.alloc(0));
    if (!m || s.mode === 'whole') return send(200, { etag: s.etag }, zip);
    const [a, b] = [Number(m[1]), Number(m[2])];
    let body = zip.subarray(a, b + 1);
    if (s.mode === 'changes' && s.n > 1) s.etag = '"two"';
    if (req.headers['if-range'] && req.headers['if-range'] !== s.etag && s.mode !== 'mixes') return send(200, { etag: s.etag }, zip);
    if (s.mode === 'lies' && s.n > 1) body = Buffer.from(body.map((x) => x ^ 1)); // the right part by its headers, not by its bytes
    const range = s.mode === 'shifts' && s.n > 1 ? `bytes ${a + 1}-${b + 1}/${zip.length}` : `bytes ${a}-${b}/${zip.length}`;
    const headers = { 'content-range': range, ...(s.mode === 'bare' ? {} : { etag: s.mode === 'mixes' && s.n > 1 ? '"two"' : s.etag }) };
    if ((s.mode === 'drops' && s.n === 2) || (s.mode === 'dead' && s.n > 1)) {
      const half = body.subarray(0, body.length >> 1);
      s.sent += half.length;
      res.writeHead(206, { 'content-length': body.length, ...headers });
      res.write(half, () => setTimeout(() => res.destroy(), 20));
      return undefined;
    }
    if (s.mode === 'slow' && s.n > 1) { // for Cancel
      res.writeHead(206, { 'content-length': body.length, ...headers });
      let at = 0;
      const t = setInterval(() => {
        if (at >= body.length || res.destroyed) { clearInterval(t); return res.end(); }
        s.sent += 16384;
        return res.write(body.subarray(at, at += 16384));
      }, 10);
      return undefined;
    }
    return send(206, headers, body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.base = `http://127.0.0.1:${server.address().port}`;
  s.close = () => server.close();
  return s;
}

/** One download with the version in `here` (null: none). */
function download(s, sha, size, here, file, { stop, url = '/p.zip', mode = 'range' } = {}) {
  Object.assign(s, { mode, etag: '"one"', sent: 0, asks: [], n: 0 });
  fs.rmSync(file, { force: true });
  return new Promise((resolve, reject) => {
    execFile(path.join(out, 'plugin-unit'), ['--delta', s.base + url, s.base, sha, String(size), here || '-', file,
      ...(stop === undefined ? [] : [String(stop)])], { encoding: 'utf8' },
    (err, so, se) => (err ? reject(new Error(se)) : resolve({ ...JSON.parse(so), log: se })));
  });
}

/** `dir` as a zip, stored as rigp pack does it or (ditto) compressed; the parent folder too if `parent`. */
function zipOf(dir, zip, stored) {
  const z = stored ? spawnSync('/usr/bin/zip', ['-0', '-X', '-D', '-q', '-r', zip, '.'], { cwd: dir })
    : spawnSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', dir, zip]);
  assert.equal(z.status, 0, String(z.stderr));
  return fs.readFileSync(zip);
}

test('DELTA: an update downloads only what changed; whatever is in doubt is downloaded whole, once', { skip, timeout: 180000 }, async () => {
  assert.ok(out && fs.existsSync(path.join(out, 'plugin-unit')), 'the unit binary (first test)');
  const work = fs.mkdtempSync(path.join(out, 'delta-'));
  const here = path.join(work, 'here');
  const next = path.join(work, 'next');
  const file = path.join(work, 'p.zip');
  for (const d of [here, next]) fs.mkdirSync(path.join(d, 'sounds'), { recursive: true });
  for (let i = 0; i < 12; i += 1) {
    const b = crypto.randomBytes(1 << 20);
    fs.writeFileSync(path.join(here, `sounds/${i}.wav`), b);
    fs.writeFileSync(path.join(next, `sounds/${i === 3 ? 'renamed' : i}.wav`), i === 7 ? crypto.randomBytes(300000) : b);
  }
  fs.writeFileSync(path.join(here, 'main.js'), 'one();');
  fs.writeFileSync(path.join(next, 'main.js'), 'two();');
  fs.writeFileSync(path.join(next, 'empty.txt'), '');
  const zip = zipOf(next, path.join(work, 'next.zip'), true);
  const [sha, size] = [sha256(zip), zip.length];
  const s = await zipServer(zip);
  const get = (o, from = here) => download(s, sha, size, from, file, o);
  const same = () => fs.readFileSync(file).equals(zip);
  try {
    let r = await get();
    assert.deepEqual([r.ok, r.asked, r.same, r.calls, same()], [true, true, true, 1, true]);
    assert.ok(r.total < 450000 && r.total === r.got && r.total === s.sent, `${r.total} bytes to come, ${s.sent} came`);
    assert.ok(!r.over);
    // an address after a redirect is asked again directly, and the first one once more when it is no longer good
    r = await get({ url: '/away.zip' });
    assert.ok(r.ok && same() && s.asks.every((x) => x.startsWith('/p.zip?signed')));
    r = await get({ url: '/away.zip', mode: 'expires' });
    assert.ok(r.ok && same() && s.sent < 450000, r.log);
    for (const mode of ['busy', 'bare']) {
      r = await get({ mode });
      assert.ok(r.ok && same() && s.sent < 450000, `${mode}: ${r.log}`);
    }
    // a dropped line goes on where it was
    r = await get({ mode: 'drops' });
    assert.ok(r.ok && same() && r.got === r.total && s.sent === r.total, `drops: ${s.sent} of ${r.total}`);

    // whole, exactly once, and the right bytes in the end
    const whole = () => s.asks.filter((x) => x.endsWith('whole')).length;
    for (const mode of ['whole', 'lies', 'shifts', 'changes', 'mixes', 'dead']) {
      r = await get({ mode });
      assert.deepEqual([mode, r.ok, same(), whole(), r.total, r.got, r.calls], [mode, true, true, 1, size, size, 1], r.log);
    }
    assert.deepEqual([(await get({}, null)).asked, same(), s.asks.length], [false, true, 1], 'nothing here: no question before it');
    r = await get({}, path.join(work, 'nothing'));
    assert.ok(r.ok && same() && whole() === 1, 'the folder is gone');
    r = await get({ mode: 'gone' });
    assert.deepEqual([r.ok, r.error, r.left], [false, 'HTTP 404', false]);
    // what the user changed, or a link in its place, is fetched
    const was = fs.readFileSync(path.join(here, 'sounds/5.wav'));
    fs.writeFileSync(path.join(here, 'sounds/5.wav'), Buffer.from(was.map((x) => x ^ 255)));
    fs.renameSync(path.join(here, 'sounds/6.wav'), path.join(work, '6.wav'));
    fs.symlinkSync(path.join(work, '6.wav'), path.join(here, 'sounds/6.wav'));
    r = await get();
    assert.ok(r.ok && same() && whole() === 0 && s.sent > 2 << 20 && s.sent < 2.6e6, `changed files: ${s.sent}`);
    assert.ok(fs.readFileSync(path.join(here, 'sounds/5.wav')).equals(Buffer.from(was.map((x) => x ^ 255))), 'only read');
    fs.writeFileSync(path.join(here, 'sounds/5.wav'), was);

    // Cancel: at once, and in the middle; nothing stays
    for (const [o, most] of [[{ stop: 0 }, 70000], [{ stop: 100000, mode: 'slow' }, 350000]]) {
      r = await get(o);
      assert.deepEqual([r.ok, r.error, r.left, r.calls, whole()], [false, 'cancelled', false, 1, 0], JSON.stringify(o));
      assert.ok(s.sent < most, `${s.sent} bytes after Cancel`);
    }
  } finally {
    s.close();
  }

  // compressed: a file that packs has to come, one a zip tool stored doesn't; here everything packs
  for (const f of fs.readdirSync(path.join(next, 'sounds'))) fs.writeFileSync(path.join(next, 'sounds', f), crypto.randomBytes(600000).toString('hex'));
  fs.cpSync(next, here, { recursive: true, force: true });
  const packed = zipOf(next, path.join(work, 'packed.zip'), false);
  const p = await zipServer(packed);
  try {
    const r = await download(p, sha256(packed), packed.length, here, file);
    assert.ok(r.ok && r.same && p.asks.length === 2 && p.asks[1].endsWith('whole'), `compressed: ${p.asks}`);
  } finally {
    p.close();
  }
});

// By hand, with two published zips: RIG_DELTA_ZIPS=<installed.zip>:<new.zip> node --test test/unit/plugins/swift-unit.test.mjs
test('DELTA: two real releases', { skip: skip || (process.env.RIG_DELTA_ZIPS ? false : 'RIG_DELTA_ZIPS'), timeout: 180000 }, async () => {
  const [a, b] = process.env.RIG_DELTA_ZIPS.split(':');
  const work = fs.mkdtempSync(path.join(out, 'real-'));
  assert.equal(spawnSync('/usr/bin/ditto', ['-x', '-k', a, path.join(work, 'here')]).status, 0);
  const zip = fs.readFileSync(b);
  const s = await zipServer(zip);
  try {
    for (const here of [path.join(work, 'here'), null]) {
      const r = await download(s, sha256(zip), zip.length, here, path.join(work, 'p.zip'));
      assert.ok(r.ok && fs.readFileSync(path.join(work, 'p.zip')).equals(zip));
      console.log(`${path.basename(b)}, ${here ? 'an update' : 'whole'}: ${s.sent} of ${zip.length} bytes in ${s.asks.length} requests, `
        + `${r.ms} ms, cpu ${r.cpuMs} ms, at most ${r.maxMB} MB`);
    }
  } finally {
    s.close();
  }
});
