// Lane N2: hostkit's My Samples scanner (native/core/src/hostkit/samples.cpp, what the native app hands the core)
// against server.js scanUserSamples, the reference. Byte for byte after one normalisation: server.js writes sample
// locations as /user-samples/<token>/<encodeURIComponent(slug)>/<encodeRel(rel)> URLs (for the web engine), hostkit as
// `<pack real dir>/<rel>` file paths (for the core); the test maps each URL onto its path and compares the JSON.
// Needs the rig-hostkit CLI: RIG_HOSTKIT_CLI=<path> (ctest `unit.hostkit-samples-parity` sets it), else the first one
// built under native/core/build*/; skipped when there is none. Trees are generated in a temp folder
// (samples-corpus.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSampleTree } from './samples-corpus.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const server = require(path.join(root, 'server.js'));

function findCli() {
  if (process.env.RIG_HOSTKIT_CLI) return process.env.RIG_HOSTKIT_CLI;
  const core = path.join(root, 'native/core');
  for (const d of fs.readdirSync(core).filter((n) => n.startsWith('build')).sort()) {
    for (const sub of ['', 'release', 'debug', 'asan']) {
      const p = path.join(core, d, sub, 'rig-hostkit');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
const CLI = findCli();
const skip = CLI ? false : 'rig-hostkit not built (cmake --build <dir> --target rig-hostkit), or set RIG_HOSTKIT_CLI';
const run = (args) => execFileSync(CLI, args, { maxBuffer: 1 << 28 }).toString('utf8');

/**
 * server.js's sample URLs → hostkit's paths: every layer `dir` and `files` value that is a /user-samples/<token>/
 * URL.
 * @param {object[]} instruments (changed in place)
 * @param {(slug:string)=>string} dirOf the pack's real folder
 */
function urlsToPaths(instruments, token, dirOf) {
  const pre = `/user-samples/${token}/`;
  const map = (u) => {
    if (typeof u !== 'string' || !u.startsWith(pre)) return u;
    const segs = u.slice(pre.length).split('/').map(decodeURIComponent);
    const dir = dirOf(segs[0]);
    return segs.length > 1 ? `${dir}/${segs.slice(1).join('/')}` : dir;
  };
  let n = 0;
  for (const inst of instruments) {
    for (const L of inst.layers) {
      if (typeof L.dir === 'string' && L.dir.startsWith(pre)) {
        L.dir = map(L.dir);
        n++;
      }
      if (L.files && typeof L.files === 'object') {
        for (const k of Object.keys(L.files)) {
          if (typeof L.files[k] === 'string' && L.files[k].startsWith(pre)) {
            L.files[k] = map(L.files[k]);
            n++;
          }
        }
      }
    }
  }
  return n;
}

function sameBytes(got, want, what) {
  if (got === want) return;
  let k = 0;
  while (k < got.length && got[k] === want[k]) k++;
  assert.fail(`${what}: differs at ${k}:\n  hostkit ${got.slice(Math.max(0, k - 120), k + 120)}\n  server  `
    + `${want.slice(Math.max(0, k - 120), k + 120)}`);
}

const TOKEN = 'n2parity';
for (const variant of ['main', 'caps', 'edge']) {
  test(`scanUserSamples on a generated tree (${variant}): byte for byte (URL → path)`, { skip }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rig n2 samples Ä ${variant}-`));
    try {
      const roots = buildSampleTree(fs.realpathSync(dir), variant).map((r) => path.resolve(r));
      const s = await server.scanUserSamples(roots, TOKEN);
      const urls = urlsToPaths(s.instruments, TOKEN, (slug) => s.packs.get(slug).dir);
      const want = JSON.stringify({ instruments: s.instruments, packs: [...s.packs], errors: s.errors });
      const got = run(['samples-raw', JSON.stringify(roots)]);
      sameBytes(got, want, `samples ${variant}`);
      console.log(`${variant}: ${s.instruments.length} instruments, ${s.packs.size} packs, ${s.errors.length} errors, `
        + `${urls} sample locations, ${Buffer.byteLength(want)} bytes: identical`);
      if (variant === 'main') {
        assert.ok(s.instruments.length > 60 && s.errors.length > 100 && urls > 100, 'the tree exercises the scanner');
      }
      if (variant === 'caps') {
        assert.equal(s.packs.size, server.USER_PACKS_MAX);
        assert.equal(s.errors.filter((e) => e.includes(`more than ${server.USER_PACKS_MAX} packs`)).length, 1);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the manifest file and the scan summary: route body, 1.x rescan answer, core-safe text', { skip }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rig n2 manifest é-')));
  try {
    const roots = buildSampleTree(dir, 'main').map((r) => path.resolve(r));
    const srv = server.createServer({ appDir: path.join(root, 'app'), port: 0, userSamples: roots, portTries: 0 });
    let body;
    let info;
    try {
      const { port } = await srv.listen();
      body = await (await fetch(`http://127.0.0.1:${port}/api/user-samples/manifest.json`)).json();
      info = Buffer.from(await (await fetch(`http://127.0.0.1:${port}/api/user-samples`)).arrayBuffer()).toString();
    } finally {
      await srv.close();
    }
    // the server's token is private: read it off the first URL
    const tok = JSON.stringify(body).match(/\/user-samples\/([^/]+)\//)[1];
    const packDirs = new Map((await server.scanUserSamples(roots, tok)).packs);
    urlsToPaths(body.instruments, tok, (slug) => packDirs.get(slug).dir);
    sameBytes(run(['samples', JSON.stringify(roots)]), JSON.stringify(body), 'GET /api/user-samples/manifest.json');
    // GET /api/user-samples (Settings' summary): server.js names its first root as the folder
    sameBytes(run(['samples-info', JSON.stringify(roots), roots[0]]), info, 'GET /api/user-samples');

    // samples-scan: 1.x's rescanUserSamples answer (main.js 'rig:rescanUserSamples') + where the manifest went
    const out = path.join(dir, 'state dir Ü', 'user-samples.json');
    const sum = JSON.parse(run(['samples-scan', JSON.stringify(roots), out]));
    const r = await server.scanUserSamples(roots, tok);
    const want = {
      count: r.instruments.length,
      instruments: r.instruments.map((i) => ({ id: i.id, name: i.name || i.id, pack: i.pack })),
      packs: [...r.packs].map(([slug, p]) => ({ slug, dir: p.dir, count: p.count })),
      roots,
      errors: r.errors,
      manifest: out,
      written: true,
    };
    // lone surrogates (a name) arrive as U+FFFD in the summary too (JSONSerialization refuses them)
    const fffd = (s) => s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
    assert.equal(JSON.stringify(sum), JSON.stringify(want, (k, v) => (typeof v === 'string' ? fffd(v) : v)));
    // the file: the route body with lone-surrogate escapes made U+FFFD (yyjson, the core's reader, rejects them)
    const file = fs.readFileSync(out, 'utf8');
    const route = run(['samples', JSON.stringify(roots)]);
    assert.ok(/\\ud[89a-f][0-9a-f]{2}/.test(route), 'the corpus has a lone surrogate (a name)');
    assert.ok(!/\\ud[89a-f][0-9a-f]{2}/.test(file), 'none in the file');
    assert.equal(file, route.replace(/(\\\\)|\\ud[89a-f][0-9a-f]{2}/g, (m, bs) => bs || '\\ufffd'));
    assert.deepEqual(fs.readdirSync(path.dirname(out)), ['user-samples.json'], 'no temp file left');

    // a manifest that cannot be written: reported, not thrown
    const blocked = JSON.parse(run(['samples-scan', JSON.stringify(roots), path.join(dir, 'loose', 'x.json')
      .replace('loose', 'My Samples Ä/loose-file.json')]));
    assert.equal(blocked.written, false);
    assert.match(blocked.writeError, /^(mkdir|open) /);
    // no manifest path: nothing written
    const none = JSON.parse(run(['samples-scan', JSON.stringify(roots)]));
    assert.deepEqual([none.manifest, none.written, none.count], [null, false, want.count]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /api/user-patches with My Samples: `user:` refs checked against the sample scan (server.js vs hostkit)',
  { skip }, async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rig-n2-patches-')));
    try {
      const a = path.join(dir, 'Samples');
      const w = (f, t) => {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, t);
      };
      w(path.join(a, 'Keys', 'manifest.json'), '[{"id":"keys","layers":[{"dir":"k","notes":["C4"]}]}]');
      const song = (ids) => JSON.stringify({ kind: 'song', schema: 2, song: { name: 'S', patch: {
        slots: ids.map((id) => ({ instrument: { type: 'sampler', id } })) } } });
      w(path.join(a, 'Keys', 'songs', 'uses keys.json'), song(['user:keys']));
      w(path.join(a, 'Keys', 'songs', 'uses missing.json'), song(['user:keys', 'user:gone']));
      const roots = [a];
      const srv = server.createServer({ appDir: path.join(root, 'app'), port: 0, userSamples: roots, portTries: 0 });
      let body;
      try {
        const { port } = await srv.listen();
        body = Buffer.from(await (await fetch(`http://127.0.0.1:${port}/api/user-patches`)).arrayBuffer()).toString();
      } finally {
        await srv.close();
      }
      assert.match(body, /uses \\"user:gone\\", which no My Samples pack has/);
      sameBytes(run(['user-patches-checked', JSON.stringify(roots)]), body, 'GET /api/user-patches (checked)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
