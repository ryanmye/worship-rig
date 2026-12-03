// Lane N2: generated My Samples trees for the hostkit samples parity test (samples-parity.test.mjs). Deterministic
// (seeded). Only manifest.json files and folders are made, in a temp folder at test time: no audio at all (the scanner
// never opens a sample; the round trip that decodes one is the ctest hostkit-core case, with a generated WAV).
//   buildSampleTree(dir, variant)  'main' (hand-made cases + 160 random manifests over two roots), 'caps' (the
//   USER_PACKS_MAX-pack cap, a 4 MiB manifest), 'edge' (links, odd names, non-UTF-8, permissions); returns the roots.
import fs from 'node:fs';
import path from 'node:path';
import { rng, USER_PACKS_MAX } from './corpus.mjs';

const pick = (r, a) => a[Math.floor(r() * a.length)];
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const q = (s) => JSON.stringify(s);

const writeText = (f, text) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const manifest = (dir, slug, text) => writeText(path.join(dir, slug, 'manifest.json'), text);

// ---- random manifests: JSON written as text, so key order, repeated keys, number spellings and escapes vary --------
// JSON string contents (already escaped). No lone surrogate: an id is the default sample folder, and server.js's
// encodeURIComponent throws on one (samples.h divergence), failing the whole scan.
const IDS = ['piano', 'Pad One', 'pad-1', 'é-strings', '漢', '🎹 keys', 'x', '0', '10', 'dup', 'dup2', 'a/b', '..',
  'C4', 'with \\"quote\\"', 'tab\\there', '\\u00e9scaped', 'shared'];
const NAMES = ['"Grand"', '""', '5', '0', 'null', 'true', '"Pad \\u00e9"', '["a",null,1]', '{"x":1}', '"🎹"',
  '"\\udc00 half"'];
const EXTS = ['"wav"', '"mp3"', '"m4a"', '"WAV"', '""', 'null', '"flac2"', '"wavvvv"', '"w.v"', '"wa/v"', '3',
  '"a#"', '"ogg"'];
const NOTE_TOKENS = ['"C4"', '"Db4"', '"F#-1"', '"Bb7"', '"A0"', '"H4"', '"C10"', '"c4"', '"C#"', '60', '0', '127',
  '128', '-1', '60.5', '-0', '6e1', '"60"', 'null', '"E♭4"', '"C4 "'];
const RELS = ['"piano"', '"pad/soft"', '"./pad//loud/"', '""', '"."', '"a/./b"', '"../out"', '"a/../b"', '"/abs"',
  '"http://x/y"', '"C:\\\\x"', '"a\\\\b"', '"a\\u0000b"', '"sp ace/é"', '"漢字"', 'null', '5', '"x:y"', '"1x:y"',
  '"_a:b"', '"%20/%2F"', '"#frag?x"', '"tab\\t"', '"🎹/C4.wav"', '"emoji 🎹"'];
const FILE_KEYS = ['C4', 'Db4', '60', '0', '__proto__', '10', '01', 'x', '', 'A#3', '4294967295', 'constructor'];

function arr(r, n, gen) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(gen());
  return `[${out.join(',')}]`;
}
/** pairs: [key (a JS string), valueText]; shuffled a little, sometimes a key repeated. */
function obj(r, pairs) {
  const p = pairs.slice();
  for (let i = p.length - 1; i > 0; i--) if (r() < 0.3) { const j = int(r, 0, i); [p[i], p[j]] = [p[j], p[i]]; }
  // a repeated key (last value wins): never a lone surrogate into a path (see IDS)
  const vals = p.map((x) => x[1]).filter((v) => !/\\ud[89a-f]/i.test(v));
  if (p.length && vals.length && r() < 0.08) p.push([p[0][0], pick(r, vals)]);
  return `{${p.map(([k, v]) => `${q(k)}:${v}`).join(',')}}`;
}
const notes = (r) => (r() < 0.75 ? arr(r, int(r, 0, 4), () => pick(r, NOTE_TOKENS.slice(0, 13)))
  : arr(r, int(r, 1, 4), () => pick(r, NOTE_TOKENS)));

function layer(r) {
  const k = r();
  if (k < 0.04) return pick(r, ['null', '5', '"str"', 'true']);
  if (k < 0.08) return arr(r, int(r, 0, 3), () => pick(r, ['1', '"a"', 'null', '{"dir":"x"}']));
  const pairs = [];
  if (r() < 0.6) pairs.push(['vel', pick(r, ['[0,63]', '[64,127]', '[0]', '[]', '"loud"'])]);
  if (r() < 0.3) {
    const files = [];
    for (let i = int(r, 0, 4); i > 0; i--) files.push([pick(r, FILE_KEYS), pick(r, RELS)]);
    pairs.push(['files', r() < 0.1 ? pick(r, ['[]', '["a","b"]', 'null', '"x"', '{}']) : obj(r, files)]);
  }
  if (r() < 0.6) pairs.push(['dir', pick(r, RELS)]);
  if (r() < 0.4) pairs.push(['notes', notes(r)]);
  if (r() < 0.25) pairs.push(['ext', pick(r, EXTS)]);
  if (r() < 0.1) pairs.push(['0', '"index key"']);
  if (r() < 0.1) pairs.push(['__proto__', '{"dir":"proto"}']);
  return obj(r, pairs);
}

let tameN = 0;
/** A mostly well-formed instrument (a unique id, plain ext, note names, folders): most of these are kept. */
function tame(r, ids) {
  const L = () => obj(r, [['vel', pick(r, ['[0,63]', '[64,127]', '[0,127]'])],
    ...(r() < 0.25 ? [['files', obj(r, [['C4', pick(r, RELS.slice(0, 4))], [pick(r, FILE_KEYS), pick(r, RELS)]])]]
      : [['dir', pick(r, RELS.slice(0, 9).concat(RELS.slice(14, 16)))]]),
    ...(r() < 0.3 ? [['notes', arr(r, int(r, 1, 3), () => pick(r, NOTE_TOKENS.slice(0, 13)))]] : [])]);
  const pairs = [['id', `"t${tameN++} ${pick(r, ids)}"`], ['name', pick(r, NAMES)], ['ext', pick(r, EXTS.slice(0, 5))],
    ['notes', arr(r, int(r, 1, 4), () => pick(r, NOTE_TOKENS.slice(0, 13)))], ['layers', arr(r, int(r, 1, 3), L)]];
  if (r() < 0.4) pairs.push(['category', '"piano"'], ['gainTrim', pick(r, ['5.0', '-3', '1e2'])]);
  if (r() < 0.3) pairs.push(['dir', pick(r, RELS.slice(0, 6))]);
  return obj(r, pairs);
}

function instrument(r, ids, { noId = false } = {}) {
  if (!noId && r() < 0.45) return tame(r, ids);
  if (r() < 0.04) return pick(r, ['null', '7', '"just text"', '[]', '[1,2]', 'false']);
  const pairs = [];
  const idk = noId ? (r() < 0.2 ? 0 : 1) : r();
  if (idk < 0.85) pairs.push(['id', `"${pick(r, ids)}"`]);
  else if (idk < 0.92) pairs.push(['id', pick(r, ['5', '""', 'null', '["a","b"]', '{"x":1}', 'true'])]);
  if (r() < 0.7) pairs.push(['name', pick(r, NAMES)]);
  const layers = () => (r() < 0.05 ? pick(r, ['{}', 'null', '"x"']) : arr(r, int(r, 0, 4), () => layer(r)));
  if (r() < 0.9) pairs.push(['layers', layers()]);
  if (r() < 0.5) pairs.push(['ext', pick(r, EXTS)]);
  if (r() < 0.15) pairs.push(['format', pick(r, EXTS)]);
  if (r() < 0.5) pairs.push(['notes', notes(r)]);
  if (r() < 0.4) pairs.push(['dir', pick(r, RELS)]);
  if (r() < 0.3) pairs.push(['category', pick(r, ['"piano"', '"pad"', '"Keys"', '3'])]);
  if (r() < 0.2) pairs.push(['group', pick(r, ['"Mine"', '"  "', '"My Samples"'])]);
  if (r() < 0.3) pairs.push(['gainTrim', pick(r, ['5.0', '-3', '1e2', '1E-2', '0.30000000000000004', '-0'])]);
  if (r() < 0.25) pairs.push(['release', pick(r, ['0.5', '2', '"1"', 'null'])]);
  if (r() < 0.06) pairs.push(['pack', '"spoofed"']);
  if (r() < 0.06) pairs.push(['10', '"index"']);
  if (r() < 0.05) pairs.push(['license', '"CC0 \\u2014 é"']);
  return obj(r, pairs);
}

function randomManifest(r, ids) {
  const k = r();
  const list = () => arr(r, int(r, 0, 5), () => instrument(r, ids));
  if (k < 0.45) return `{"instruments":${list()}${r() < 0.3 ? ',"app":"worship-rig"' : ''}}`;
  if (k < 0.65) return list();
  if (k < 0.85) {  // the object map form: {instruments: {id: {...}}}
    const pairs = [];
    for (let i = int(r, 0, 4); i > 0; i--) {
      const v = r() < 0.1 ? pick(r, ['null', '5', '[{"dir":"a"}]', '"x"']) : instrument(r, ids, { noId: true });
      pairs.push([JSON.parse(`"${pick(r, ids.concat(['', '7', '__proto__']))}"`), v]);
    }
    return `{"instruments":${obj(r, pairs)}}`;
  }
  return pick(r, ['{"instruments":{}}', '{"instruments":[]}', '[]', '{}', '{"instruments":null}', '"text"', '5',
    'null', '{"instruments":"x"}', '{"instruments":[1,]}', '\ufeff{"instruments":[]}', '{"instruments":[', '',
    '{"a":1,}', '{"instruments":[{"id":"bad\\x"}]}']);
}

// ---- trees --------------------------------------------------------------------------------------------------------

/** The hand-made cases every variant shares a root with. */
function handmade(a, outside) {
  // a plain pack, the 1.x importer's shape
  manifest(a, 'Grand Piano', JSON.stringify({ instruments: [{ id: 'grand', name: 'Grand', category: 'piano',
    ext: 'wav', release: 0.4, layers: [{ vel: [0, 63], dir: 'soft', notes: ['C4', 'F#4', 60] },
      { vel: [64, 127], dir: 'loud', notes: ['C4'] }] }] }, null, 2));
  // files maps, an index key, __proto__, numbers as notes
  manifest(a, 'Files Pack', '{"instruments":[{"id":"files","ext":"m4a","layers":[{"files":{"C4":"s/C4.m4a",'
    + '"60":"s/60.m4a","__proto__":"s/p.m4a","D4":"../x.m4a","E4":"/abs.m4a","F4":""}},{"files":{}}]}]}');
  // the S5 checks
  manifest(a, 'Bad Ext', '{"instruments":[{"id":"bad-ext","ext":"w/v","layers":[{"dir":"x"}]},'
    + '{"id":"bad-notes","notes":["C4","H9"],"layers":[{"dir":"a"},{"dir":"b","notes":["C4"]},'
    + '{"files":{"C4":"c.wav"}}]},'
    + '{"id":"bad-layer-ext","layers":[{"ext":"a.b"},{"dir":"ok"}]}]}');
  manifest(a, 'Dup Ids', '[{"id":"grand","layers":[{"dir":"x"}]},{"id":"dup-here","layers":[{}]},'
    + '{"id":"dup-here","layers":[{}]}]');
  manifest(a, 'Object Map', '{"instruments":{"m1":{"name":"M1","layers":[{"dir":"m"}]},"7":{"id":"seven",'
    + '"layers":[{}]},"m3":null,"m4":[1],"":{"layers":[{}]}}}');
  manifest(a, 'Empty List', '{"instruments":[]}');
  manifest(a, 'No List', '{"sounds":[]}');
  manifest(a, 'Broken JSON', '{"instruments":[{"id":"x",}]}');
  manifest(a, 'BOM', '\ufeff{"instruments":[]}');
  fs.mkdirSync(path.join(a, 'No Manifest', 'piano'), { recursive: true });
  fs.mkdirSync(path.join(a, 'Manifest Dir', 'manifest.json'), { recursive: true });
  manifest(a, '.hidden', '{"instruments":[{"id":"hidden","layers":[{}]}]}');
  writeText(path.join(a, 'loose-file.json'), '{}');
  writeText(path.join(a, 'manifest.json'), '{}');
  // links: inside the root (kept), outside (skipped with a message), dangling, a manifest that links out
  manifest(outside, 'Elsewhere', '{"instruments":[{"id":"elsewhere","layers":[{}]}]}');
  fs.symlinkSync(path.join(outside, 'Elsewhere'), path.join(a, 'Outside Link'));
  fs.symlinkSync('Grand Piano', path.join(a, 'zz Inside Link'));
  fs.symlinkSync('nowhere', path.join(a, 'Dangling'));
  fs.mkdirSync(path.join(a, 'Manifest Link'));
  fs.symlinkSync(path.join(outside, 'Elsewhere', 'manifest.json'), path.join(a, 'Manifest Link', 'manifest.json'));
  // names: numeric order, case, accents, spaces, a colon
  for (const n of ['pack 10', 'pack 9', 'Pack 1', 'pâck', 'pack: colon', 'PACK 2']) {
    manifest(a, n, `[{"id":${q(`id-${n}`)},"layers":[{"dir":"d"}]}]`);
  }
}

/**
 * @param {string} dir an empty temp folder
 * @param {'main'|'caps'|'edge'} variant
 * @returns {string[]} the roots, in priority order (some need not exist)
 */
export function buildSampleTree(dir, variant = 'main') {
  const a = path.join(dir, 'My Samples Ä');
  const b = path.join(dir, 'second root');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const roots = [a, path.join(dir, 'missing root'), b, path.join(a, 'loose-file.json')];
  if (variant === 'main') {
    handmade(a, outside);
    const r = rng(2026);
    const ids = IDS.slice();
    for (let i = 0; i < 160; i++) {
      const root = i % 3 ? a : b;
      const slug = i % 17 === 0 ? 'Grand Piano' : `rand ${i} ${pick(r, ['', 'é', '漢', '🎹', 'x'])}`.trim();
      manifest(root, slug, randomManifest(r, ids));
    }
    manifest(b, 'Grand Piano', '{"instruments":[{"id":"second-grand","layers":[{}]}]}'); // the earlier root wins
    manifest(b, 'Shared Ids', '{"instruments":[{"id":"grand","layers":[{}]},{"id":"b-only","layers":[{}]}]}');
  } else if (variant === 'caps') {
    // exactly 4 MiB (read) and one byte more (too large)
    const big = (n) => {
      const head = '{"instruments":[{"id":"big' + n + '","layers":[{"dir":"d"}],"pad":"';
      const tail = '"}]}';
      return head + 'x'.repeat(n - head.length - tail.length) + tail;
    };
    manifest(a, 'Big Ok', big(4 * 1024 * 1024).replace('big4194304', 'bigok'));
    manifest(a, 'Big Over', big(4 * 1024 * 1024 + 1));
    // USER_PACKS_MAX + 60 folders (CONVFIX: the cap is 2000, was 500): the scan stops at USER_PACKS_MAX registered
    // packs with one error line (a later root too); some without a manifest don't count
    for (let i = 0; i < USER_PACKS_MAX + 60; i++) {
      if (i % 50 === 7) fs.mkdirSync(path.join(a, `p${i}`));
      else manifest(a, `p${i}`, `[{"id":"i${i}","layers":[{}]}]`);
    }
    manifest(b, 'late', '[{"id":"late","layers":[{}]}]');
  } else {
    // edge: a root that is a link, a pack folder whose name is not UTF-8, deep nesting, an unreadable manifest
    handmade(a, outside);
    fs.symlinkSync(a, path.join(dir, 'root link'));
    roots.splice(1, 0, path.join(dir, 'root link'));
    // APFS (macOS CI) refuses names that aren't valid UTF-8 (EILSEQ): those entries exist only where the file system
    // takes them, and the parity check compares whatever tree was built (RED on 58251182, macos-15)
    const nonUtf8 = (() => {
      const probe = Buffer.concat([Buffer.from(dir + '/probe-'), Buffer.from([0xff])]);
      try { fs.mkdirSync(probe); fs.rmdirSync(probe); return true; } catch (e) {
        if (e.code === 'EILSEQ') return false;
        throw e;
      }
    })();
    if (nonUtf8) {
      const bad = Buffer.concat([Buffer.from(a + '/bad-'), Buffer.from([0xff, 0xfe]), Buffer.from(' name')]);
      fs.mkdirSync(bad);
      fs.writeFileSync(Buffer.concat([bad, Buffer.from('/manifest.json')]), '[{"id":"bad-bytes","layers":[{}]}]');
    }
    manifest(a, 'Deep', `{"instruments":[{"id":"deep","layers":[{"x":${'['.repeat(200)}${']'.repeat(200)}}]}]}`);
    manifest(a, 'Quote " Back \\ Slash', '[{"id":"qbs","layers":[{"dir":"a b"}]}]');
    manifest(a, 'Tab\tNew\nLine', '[{"id":"tnl","layers":[{}]}]');
    manifest(a, 'NFC é', '[{"id":"nfc","layers":[{}]}]');
    manifest(a, 'NFD e\u0301', '[{"id":"nfd","layers":[{}]}]');
    if (process.getuid && process.getuid() !== 0) {  // root reads anything: no EACCES to see
      manifest(a, 'Locked', '[{"id":"locked","layers":[{}]}]');
      fs.chmodSync(path.join(a, 'Locked', 'manifest.json'), 0o000);
    }
    // n2-skeptic F4: a link with a UTF-8 name to a non-UTF-8 folder inside the root, and a root that is a link to a
    // non-UTF-8 folder: Node's realpath decodes (U+FFFD), so the stat fails and both are skipped, silently
    if (nonUtf8) {
      const badName = Buffer.concat([Buffer.from('bad2-'), Buffer.from([0xff]), Buffer.from('x')]);
      fs.mkdirSync(Buffer.concat([Buffer.from(a + '/'), badName]));
      fs.writeFileSync(Buffer.concat([Buffer.from(a + '/'), badName, Buffer.from('/manifest.json')]),
        '[{"id":"via-bad","layers":[{}]}]');
      fs.symlinkSync(badName, path.join(a, 'good link to bad'));
      const badRoot = Buffer.concat([Buffer.from(path.join(dir, 'R')), Buffer.from([0xfe])]);
      fs.mkdirSync(Buffer.concat([badRoot, Buffer.from('/P')]), { recursive: true });
      fs.writeFileSync(Buffer.concat([badRoot, Buffer.from('/P/manifest.json')]),
        '[{"id":"in-bad-root","layers":[{}]}]');
      fs.symlinkSync(badRoot, path.join(dir, 'bad root link'));
      roots.push(path.join(dir, 'bad root link'));
    }
    // URL-special characters in a pack name and in rels: server.js percent-encodes them, the core gets them as is
    manifest(a, 'Hash #2 50% ?q', '[{"id":"hash","layers":[{"dir":"p%20q#x?y"},{"files":{"C4":"a%41/b#c.wav"}}]}]');
    fs.mkdirSync(path.join(b, 'Grand Piano'), { recursive: true });  // no manifest here: not a duplicate
    manifest(b, 'Files Pack', '[{"id":"files2","layers":[{}]}]');     // a duplicate of a registered pack
  }
  return roots;
}
