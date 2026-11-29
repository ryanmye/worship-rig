// Lane N4: hostkit's pad-folder listing (native/core/src/hostkit/pads.cpp, window.rig.listPads in the native app)
// against server.js listPads / walkPads, the reference (1.x's rig.listPads). Byte for byte, with server.js's `url`
// left out (the core opens `<pads dir>/<path>` itself). Needs the rig-hostkit CLI: RIG_HOSTKIT_CLI=<path> (ctest
// `unit.hostkit-pads-parity` sets it), else the first one built under native/core/build*/; skipped when there is
// none. Trees are generated in a temp folder (empty files: walkPads only looks at names and types).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { createServer } = require(path.join(root, 'server.js'));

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
const hostkit = (dir) => execFileSync(CLI, ['pads', dir], { maxBuffer: 1 << 26 }).toString('utf8');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'rig pads parity Ü-'));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

/** server.js's answer for `dir` as hostkit gives it: listPads() without `url`, as JSON. */
async function reference(dir) {
  const s = createServer({ appDir: path.join(root, 'app'), padsRoot: dir });
  const list = await s.listPads();
  return JSON.stringify(Array.isArray(list) ? list.map(({ name, path: p }) => ({ name, path: p })) : list);
}

function sameBytes(got, want, what) {
  if (got === want) return;
  let k = 0;
  while (k < got.length && got[k] === want[k]) k++;
  assert.fail(`${what}: differs at ${k}:\n  hostkit ${got.slice(Math.max(0, k - 160), k + 160)}\n  server  `
    + `${want.slice(Math.max(0, k - 160), k + 160)}`);
}

const touch = (f) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '');
};
const link = (target, f) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.symlinkSync(target, f);
};

/** APFS (macOS CI) refuses names that are not valid UTF-8 (EILSEQ): such entries exist only where the FS takes them. */
function nonUtf8Ok(dir) {
  const probe = Buffer.concat([Buffer.from(`${dir}/probe-`), Buffer.from([0xff])]);
  try {
    fs.mkdirSync(probe);
    fs.rmdirSync(probe);
    return true;
  } catch (e) {
    if (e.code === 'EILSEQ' || e.code === 'EINVAL') return false;
    throw e;
  }
}

/** A pad folder 1.x users have: keys in every spelling, nesting, junk, links in and out, odd names. */
function mainTree(dir, outside) {
  const keys = ['C', 'C#', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const exts = ['.wav', '.WAV', '.mp3', '.m4a', '.ogg', '.flac', '.aiff', '.aif', '.Mp3', '.txt', '.wave', ''];
  keys.forEach((k, i) => {
    touch(path.join(dir, `${k} Pad${exts[i % exts.length]}`));
    touch(path.join(dir, 'Minor', `${k}m pad ${i + 1}${exts[(i + 3) % exts.length]}`));
    touch(path.join(dir, 'Warm', 'Set 2', `Warm ${k} ${i * 7}.m4a`));
  });
  for (const n of ['pad 10.wav', 'pad 9.wav', 'pad 100.wav', 'Pad 1.wav', 'élan.wav', 'Ölpad.mp3', 'zebra.wav',
    'Zebra2.wav', '日本 パッド.wav', 'a b  c.wav', 'quote " back \\ slash.wav', 'tab\there.wav', 'emoji 🎹.wav',
    '.hidden.wav', 'x.wav.bak', 'combining é.wav', 'precomposed é.wav']) touch(path.join(dir, n));
  touch(path.join(dir, '.git', 'objects', 'x.wav'));
  touch(path.join(dir, '.Trashes', 'old.wav'));
  for (let d = 1; d <= 7; d++) {
    touch(path.join(dir, 'deep', ...Array.from({ length: d }, (_, j) => `L${j + 1}`), `d${d}.wav`));
  }
  fs.mkdirSync(path.join(dir, 'empty'), { recursive: true });
  touch(path.join(outside, 'Outside.wav'));
  touch(path.join(outside, 'odir', 'X.wav'));
  link(path.join(dir, 'Warm', 'Set 2'), path.join(dir, 'A warm link'));
  link(path.join(dir, 'C Pad.wav'), path.join(dir, 'link to C.wav'));
  link('../Minor/Am pad 12.wav', path.join(dir, 'rel', 'rel link.wav'));
  link(path.join(outside, 'Outside.wav'), path.join(dir, 'outside.wav'));
  link(path.join(outside, 'odir'), path.join(dir, 'odir'));
  link(path.join(dir, 'nothing.wav'), path.join(dir, 'broken.wav'));
  link(path.join(dir, 'loop'), path.join(dir, 'loop'));
  link(dir, path.join(dir, 'Minor', 'up'));
  link(path.join(dir, 'deep', 'L1', 'L2', 'L3'), path.join(dir, 'shortcut')); // L4.. reached at a smaller depth
  touch(path.join(dir, 'notes.txt'));
  link(path.join(dir, 'notes.txt'), path.join(dir, 'notes.wav'));
  link(path.join(dir, 'Minor'), path.join(dir, 'zz minor again')); // the same real folder: walked once
}

test('pads parity: a 1.x-style pad folder (names, order, extensions, links, depth)', { skip }, async () => {
  const dir = path.join(temp, 'main Pads Ü');
  const out = path.join(temp, 'main outside');
  mainTree(dir, out);
  const want = await reference(dir);
  assert.ok(JSON.parse(want).length > 40, 'the reference lists the tree');
  sameBytes(hostkit(dir), want, 'main');
  // the pad folder through a link to it, and given with a trailing slash / a dot segment
  link(dir, path.join(temp, 'pads link'));
  sameBytes(hostkit(path.join(temp, 'pads link')), await reference(path.join(temp, 'pads link')), 'root link');
  sameBytes(hostkit(`${dir}/./`), await reference(`${dir}/./`), 'dot segment');
});

test('pads parity: the caps (2000 files, 5000 folders)', { skip }, async () => {
  const files = path.join(temp, 'caps files');
  for (let i = 0; i < 2100; i++) touch(path.join(files, i % 2 ? 'b' : 'a', `${i}.wav`));
  touch(path.join(files, 'z.wav'));
  const want = await reference(files);
  // server.js's cap returns from the folder that reached it; the folder above it goes on with its own files, so z.wav
  // still comes (2001): kept as it is, for parity
  assert.equal(JSON.parse(want).length, 2001);
  sameBytes(hostkit(files), want, 'file cap');
  const dirs = path.join(temp, 'caps dirs');
  for (let i = 0; i < 5100; i++) fs.mkdirSync(path.join(dirs, 'd', String(i)), { recursive: true });
  for (const i of [0, 4990, 4997, 4998, 5050]) touch(path.join(dirs, 'd', String(i), `p${i}.wav`));
  touch(path.join(dirs, 'zz.wav'));
  const want2 = await reference(dirs);
  sameBytes(hostkit(dirs), want2, 'folder cap');
  assert.deepEqual(JSON.parse(want2).map((x) => x.path), ['d/0/p0.wav', 'd/4990/p4990.wav', 'd/4997/p4997.wav',
    'zz.wav']);
});

test('pads parity: missing, a file, an empty folder, an unreadable folder, non-UTF-8 names', { skip }, async () => {
  for (const d of [path.join(temp, 'nope'), path.join(temp, 'main Pads Ü', 'C Pad.wav')]) {
    sameBytes(hostkit(d), await reference(d), d);
  }
  assert.equal(hostkit(path.join(temp, 'nope')), '{"error":"missing"}');
  const empty = path.join(temp, 'empty pads');
  fs.mkdirSync(empty);
  sameBytes(hostkit(empty), await reference(empty), 'empty');
  const edge = path.join(temp, 'edge');
  touch(path.join(edge, 'C.wav'));
  touch(path.join(edge, 'locked', 'D.wav'));
  if (process.getuid && process.getuid() !== 0) fs.chmodSync(path.join(edge, 'locked'), 0o000);
  if (nonUtf8Ok(edge)) {
    fs.writeFileSync(Buffer.concat([Buffer.from(`${edge}/bad-`), Buffer.from([0xff, 0xfe]), Buffer.from('.wav')]), '');
    const bd = Buffer.concat([Buffer.from(`${edge}/bad dir `), Buffer.from([0xc3])]);
    fs.mkdirSync(bd);
    fs.writeFileSync(Buffer.concat([bd, Buffer.from('/E.wav')]), '');
  }
  try {
    sameBytes(hostkit(edge), await reference(edge), 'edge');
  } finally {
    fs.chmodSync(path.join(edge, 'locked'), 0o755);
  }
});
