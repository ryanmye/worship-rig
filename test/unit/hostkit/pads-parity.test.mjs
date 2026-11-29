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

// ---- n4-skeptic: more generated trees (links, exact caps, unicode, huge names, churn) ----------------------------

test('pads parity (n4-skeptic): link chains, loops, a parent, a same-prefix sibling, FIFOs', { skip }, async () => {
  const dir = path.join(temp, 'sk links');
  touch(path.join(dir, 'real', 'X.wav'));
  link(path.join(dir, 'a2'), path.join(dir, 'a1')); // a1 -> a2 -> a3 -> real: walked once, under the first name
  link('a3', path.join(dir, 'a2'));
  link(path.join(dir, 'real'), path.join(dir, 'a3'));
  link(path.join(dir, 'lb'), path.join(dir, 'la')); // la <-> lb: ELOOP
  link(path.join(dir, 'la'), path.join(dir, 'lb'));
  link(path.dirname(dir), path.join(dir, 'parent')); // the folder above the pad folder: outside
  link('..', path.join(dir, 'real', 'dotdot')); // back to the root, relative
  touch(path.join(`${dir}2`, 'Y.wav')); // '<root>2' starts with '<root>' but is not inside it
  link(`${dir}2`, path.join(dir, 'sib'));
  link(path.join(`${dir}2`, 'Y.wav'), path.join(dir, 'sib file.wav'));
  link('/dev/null', path.join(dir, 'null.wav'));
  try {
    execFileSync('mkfifo', [path.join(dir, 'fifo.wav')]);
    execFileSync('mkfifo', [path.join(dir, 'real', 'f2')]);
    link(path.join(dir, 'real', 'f2'), path.join(dir, 'fifo link.wav'));
  } catch { /* no mkfifo: the rest still runs */ }
  for (let d = 1; d <= 6; d++) { // a chain of folder links, each one level deeper: depth counts the walk, not the disk
    touch(path.join(dir, 'chain', ...Array.from({ length: d }, (_, j) => `c${j}`), `chain${d}.wav`));
  }
  link(path.join(dir, 'chain', 'c0', 'c1', 'c2', 'c3', 'c4'), path.join(dir, 'chain', 'zz deep'));
  // permissions (as a user that is not root): a folder that can be read but not searched lists its names from
  // readdir's types alone; one that can be searched but not read counts as a folder and lists nothing; a link into
  // the unsearchable one fails its realpath
  const locks = process.getuid && process.getuid() !== 0;
  if (locks) {
    touch(path.join(dir, 'noexec', 'a.wav'));
    touch(path.join(dir, 'noread', 'b.wav'));
    link(path.join(dir, 'noexec', 'a.wav'), path.join(dir, 'into.wav'));
    fs.chmodSync(path.join(dir, 'noexec'), 0o444);
    fs.chmodSync(path.join(dir, 'noread'), 0o111);
  }
  let want;
  try {
    want = await reference(dir);
    sameBytes(hostkit(dir), want, 'links');
  } finally {
    if (locks) {
      fs.chmodSync(path.join(dir, 'noexec'), 0o755);
      fs.chmodSync(path.join(dir, 'noread'), 0o755);
    }
  }
  // depth 4 = chain/c0/c1/c2 (c3 is not walked); 'zz deep' reaches c4 at depth 2; 'c1' sorts before 'chain1.wav'
  assert.deepEqual(JSON.parse(want).map((x) => x.path).filter((x) => !x.startsWith('noexec/')), ['a1/X.wav',
    'chain/c0/c1/c2/chain3.wav', 'chain/c0/c1/chain2.wav', 'chain/c0/chain1.wav', 'chain/zz deep/c5/chain6.wav',
    'chain/zz deep/chain5.wav']);
  // the root through a relative link to a link to it, and a root given with '..' segments
  link('sk links', path.join(temp, 'sk l2'));
  link('sk l2', path.join(temp, 'sk l1'));
  sameBytes(hostkit(path.join(temp, 'sk l1')), await reference(path.join(temp, 'sk l1')), 'root link chain');
  const dots = `${dir}/real/../real/..`;
  sameBytes(hostkit(dots), await reference(dots), 'dot-dot root');
  // a root that is a link loop / a dangling link: missing
  link(path.join(temp, 'sk rl'), path.join(temp, 'sk rl'));
  link(path.join(temp, 'nowhere'), path.join(temp, 'sk dangling'));
  for (const r of ['sk rl', 'sk dangling']) {
    sameBytes(hostkit(path.join(temp, r)), await reference(path.join(temp, r)), r);
    assert.equal(hostkit(path.join(temp, r)), '{"error":"missing"}');
  }
});

test('pads parity (n4-skeptic): exactly at the caps, one under and one over', { skip }, async () => {
  for (const [n, extra] of [[2000, 0], [1999, 2], [2000, 1], [1000, 1000]]) {
    const dir = path.join(temp, `sk files ${n}+${extra}`);
    for (let i = 0; i < n; i++) touch(path.join(dir, 'a', `${i}.wav`));
    for (let i = 0; i < extra; i++) touch(path.join(dir, `z${i}.wav`));
    const want = await reference(dir);
    sameBytes(hostkit(dir), want, `files ${n}+${extra}`);
  }
  // folders: the root counts, so 4999 sub-folders make exactly 5000; 5000 make 5001
  for (const subs of [4998, 4999, 5000]) {
    const dir = path.join(temp, `sk dirs ${subs}`);
    for (let i = 0; i < subs; i++) fs.mkdirSync(path.join(dir, `d${String(i).padStart(4, '0')}`), { recursive: true });
    touch(path.join(dir, `d${String(subs - 1).padStart(4, '0')}`, 'last.wav'));
    touch(path.join(dir, 'zz.wav'));
    const want = await reference(dir);
    sameBytes(hostkit(dir), want, `dirs ${subs}`);
    assert.equal(JSON.parse(want).some((x) => x.name === 'last.wav'), subs <= 4999, `dirs ${subs}: last.wav`);
  }
});

test('pads parity (n4-skeptic): unicode (NFC + NFD side by side, digits, case), huge names', { skip }, async () => {
  const dir = path.join(temp, 'sk unicode');
  const names = ['é.wav'.normalize('NFC'), 'é.wav'.normalize('NFD'), 'Ü pad.wav'.normalize('NFD'), 'a.wav', 'A.wav',
    'pad ２.wav', 'pad 10.wav', 'pad ٣.wav', 'pad 3.wav', '한국어 패드.wav', '한국어 패드.wav'.normalize('NFD'),
    'שלום.wav', '👨‍👩‍👧 pad.wav', 'x​.wav', 'ﬁ.wav', 'fi.wav', 'ß.wav', 'ss.wav', 'Ω.WAV', 'İ.wav', 'line\nbreak.wav',
    'del\u007f.wav', 'u2028 .wav', 'nul-ish \u0001.wav', 'fffd �.wav', 'x.WAV', 'x.Wav', 'y.wAv'];
  for (const n of names) touch(path.join(dir, n));
  touch(path.join(dir, 'Ü dir'.normalize('NFD'), 'C.wav'));
  touch(path.join(dir, 'Ü dir'.normalize('NFC'), 'D.wav'));
  // huge names: 255 bytes (NAME_MAX), in ASCII and in 2- and 3-byte characters
  touch(path.join(dir, `${'a'.repeat(251)}.wav`));
  touch(path.join(dir, `${'é'.repeat(125)}.wav`)); // 250 + 4 bytes
  touch(path.join(dir, `${'漢'.repeat(83)}.wav`)); // 249 + 4 bytes
  fs.mkdirSync(path.join(dir, 'b'.repeat(255)));
  touch(path.join(dir, 'b'.repeat(255), `${'c'.repeat(251)}.wav`));
  if (nonUtf8Ok(dir)) { // encoded surrogates, overlongs, past U+10FFFF, a truncated sequence: Node's U+FFFD rules
    const raw = [[0xed, 0xa0, 0x80], [0xc0, 0xaf], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82], [0xf0, 0x9f, 0x8e]];
    for (const bytes of raw) {
      fs.writeFileSync(Buffer.concat([Buffer.from(`${dir}/raw-`), Buffer.from(bytes), Buffer.from('.wav')]), '');
    }
  }
  sameBytes(hostkit(dir), await reference(dir), 'unicode');
  if (process.platform === 'linux') { // PATH_MAX 4096 (macOS: 1024, where such a root is just missing)
    // a pad folder whose own path is ~3.6 kB: two levels down its paths pass PATH_MAX (4096), so realpath / opendir
    // fail there (ENAMETOOLONG) and the walk skips them, as Node's does
    const long = path.join(temp, 'sk long');
    fs.mkdirSync(long);
    const cwd = process.cwd();
    let deepRoot = long;
    try {
      process.chdir(long);
      for (let i = 0; i < 18; i++) {
        const seg = `${String(i).padStart(2, '0')}${'L'.repeat(250)}`;
        fs.mkdirSync(seg);
        fs.writeFileSync(path.join(seg, `p${i}.wav`), '');
        process.chdir(seg);
        if (i < 14) deepRoot = path.join(deepRoot, seg);
      }
    } finally {
      process.chdir(cwd);
    }
    assert.ok(deepRoot.length > 3500 && deepRoot.length < 4000, String(deepRoot.length));
    const wantLong = await reference(deepRoot);
    sameBytes(hostkit(deepRoot), wantLong, 'past PATH_MAX');
    assert.ok(JSON.parse(wantLong).length >= 1, wantLong.slice(0, 80));
    execFileSync('rm', ['-rf', long]); // node's rmSync cannot unlink past PATH_MAX; rm walks with openat / fts
  }
  // ... and a root given as a path past PATH_MAX: missing in both
  const tooLong = `${temp}/${'x/'.repeat(2100)}`;
  sameBytes(hostkit(tooLong), await reference(tooLong), 'root past PATH_MAX');
});

test('pads (n4-skeptic): a tree that changes under the walk never crashes and always answers a listing', { skip },
  async () => {
    const dir = path.join(temp, 'sk churn');
    for (let i = 0; i < 300; i++) touch(path.join(dir, `d${i % 30}`, `${i}.wav`));
    const { spawn } = await import('node:child_process');
    // a separate process creates and removes files, folders and links while hostkit lists
    const churn = spawn(process.execPath, ['-e', `
      const fs = require('fs'), p = require('path'), d = ${JSON.stringify(dir)};
      const end = Date.now() + 4000;
      for (let k = 0; Date.now() < end; k++) {
        const s = p.join(d, 'd' + (k % 30));
        try { fs.rmSync(s, { recursive: true, force: true }); } catch {}
        try {
          fs.mkdirSync(s, { recursive: true });
          for (let i = 0; i < 10; i++) fs.writeFileSync(p.join(s, i + '.wav'), '');
        } catch {}
        try { fs.symlinkSync(p.join(d, 'd' + ((k + 7) % 30)), p.join(d, 'l' + (k % 5))); } catch {}
        try { fs.unlinkSync(p.join(d, 'l' + ((k + 2) % 5))); } catch {}
      }`], { stdio: 'ignore' });
    const done = new Promise((ok) => churn.on('exit', ok));
    let runs = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 3500) {
      const out = hostkit(dir); // throws on a crash or a non-zero exit
      const v = JSON.parse(out);
      assert.ok(Array.isArray(v), out.slice(0, 200));
      for (const e of v) assert.ok(typeof e.name === 'string' && typeof e.path === 'string');
      runs++;
    }
    await done;
    assert.ok(runs > 3, `only ${runs} listings`);
  });
