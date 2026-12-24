// Is the Windows core's sound the Mac's? Compares the WAVs rig_render wrote for the golden ids, file by file, with the
// same revision's renders from other systems (windows.yml's `renders` job).
//   node identity.mjs <windows golden-out> <out dir> <name>=<golden-out> [<name>=<golden-out> ...]
// A golden-out holds <list>/<id>.wav (cmake/run_golden.cmake). Writes identity.txt and identity.json. Differences are
// reported, never a failure: the goldens' own tolerances decide (ctest golden.*). Files that differ from `linux` (the
// same instruction set) are kept in <out dir>/differ, to be compared elsewhere too.
// Known without Windows (23 December 2026): an Apple Silicon Mac and x86-64 Linux agree byte for byte in 67 of 118; the
// largest difference in the others is -82.2 dBFS (NEON and SSE add in another order).
// Measured on Windows the same day: 96 of 118 like Linux, the largest difference -101.8 dBFS (fx-row-sweep). The cause
// isn't known; pffft's cosf/sinf twiddles from Microsoft's library are not it (rounded from double: the same 96).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readWav } from '../../../tools/golden/wav.mjs';

const [winDir, outDir, ...refArgs] = process.argv.slice(2);
const list = (dir) => new Map(fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.wav'))
  .sort().map((f) => [path.basename(f, '.wav'), path.join(dir, f)]));
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const db = (x) => (x > 0 ? (20 * Math.log10(x)).toFixed(1) : '-inf');

const win = list(winDir);
const out = { files: win.size, hashes: Object.fromEntries([...win].map(([id, f]) => [id, sha(f)])), against: {} };
const lines = [`Windows rendered ${win.size} golden files.`];
for (const arg of refArgs) {
  const [name, dir] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)];
  if (!fs.existsSync(dir)) {
    lines.push(`${name}: no renders to compare with (${dir})`);
    continue;
  }
  const ref = list(dir);
  const same = [];
  const differ = [];
  const missing = [...new Set([...win.keys(), ...ref.keys()])].filter((id) => !win.has(id) || !ref.has(id));
  for (const [id, f] of win) {
    if (!ref.has(id)) continue;
    if (sha(ref.get(id)) === out.hashes[id]) {
      same.push(id);
      continue;
    }
    const a = readWav(f);
    const b = readWav(ref.get(id));
    let max = 0;
    let sum = 0;
    let n = 0;
    let samples = 0;
    a.chs.forEach((ch, c) => ch.forEach((x, i) => {
      const d = Math.abs(x - (b.chs[c]?.[i] ?? 0));
      if (d > 0) samples++;
      if (d > max) max = d;
      sum += d * d;
      n++;
    }));
    differ.push({ id, max, maxDb: db(max), rmsDb: db(Math.sqrt(sum / n)), samples, of: n,
      sameLength: a.chs.length === b.chs.length && a.chs[0].length === b.chs[0].length });
  }
  differ.sort((x, y) => y.max - x.max);
  out.against[name] = { same: same.length, differ, missing };
  if (name === 'linux' && differ.length) {
    fs.mkdirSync(path.join(outDir, 'differ'), { recursive: true });
    for (const d of differ) fs.copyFileSync(win.get(d.id), path.join(outDir, 'differ', `${d.id}.wav`));
  }
  lines.push(`${name}: ${same.length} of ${same.length + differ.length} byte-identical`
    + `${differ.length ? `; largest difference ${differ[0].maxDb} dBFS (${differ[0].id})` : ''}`
    + `${missing.length ? `; not on both: ${missing.join(', ')}` : ''}`);
  for (const d of differ) {
    lines.push(`  ${d.id}: max ${d.maxDb} dBFS, rms ${d.rmsDb} dBFS, ${d.samples} of ${d.of} samples`
      + `${d.sameLength ? '' : ', LENGTHS DIFFER'}`);
  }
}
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'identity.json'), `${JSON.stringify(out, null, 1)}\n`);
fs.writeFileSync(path.join(outDir, 'identity.txt'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
