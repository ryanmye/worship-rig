// N6a: one importer run over the in-memory adapter, written without node:* so the same file runs in Node and in
// Chromium (core-browser.test.mjs compares the two). `mods` = { core, memoryAdapter, parser }; `input` = the
// library as plain data ({ files: [{ path, type, b64?, target? }], lib, out, cache, repoRoot, home }).

const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** @returns {Promise<object>} plain data: parsed fixtures, the scan, the import, the files written */
export async function runScenario(mods, input) {
  const { core, memoryAdapter, parser } = mods;
  const M = memoryAdapter({
    env: { home: input.home, cwd: '/', pid: 4242, cpus: 4, repoRoot: input.repoRoot },
    encoders: () => ({ ffmpeg: true, afconvert: false, ffmpegPath: '/x/ffmpeg' }),
    convert: async (job, ctx, A) => {
      await A.write(job.dst, await A.read(job.src));
      return { ok: true };
    },
  });
  for (const f of input.files) {
    if (f.type === 'file') M.put(f.path, { type: 'file', data: fromB64(f.b64) });
    else if (f.type === 'symlink') M.put(f.path, { type: 'symlink', target: f.target });
    else M.put(f.path, { type: 'dir' });
  }
  const A = core.scopedAdapter(M, { readRoots: [input.lib], outHome: input.out, cache: input.cache, repoRoot: input.repoRoot });
  const imp = core.createImporterCore(A);
  const parsed = {};
  for (const f of input.files) {
    if (!f.path.endsWith('.exs') || f.path.includes('Broken')) continue;
    parsed[f.path] = JSON.parse(JSON.stringify(parser.parseExs(fromB64(f.b64))));
  }
  const scan = await imp.scanLibrary({ roots: [input.lib], out: input.out, cache: input.cache });
  const events = [];
  const result = await imp.importInstruments({
    roots: [input.lib], out: input.out, cache: input.cache, allowedOut: [input.out], freeBytes: 1e12, jobs: 2,
    exsPaths: scan.instruments.map((i) => i.exsPath), onProgress: (e) => events.push(e),
  });
  const written = Object.fromEntries(Object.entries(M.filesUnder(input.out)).map(([k, v]) => [k, v.length]));
  const manifest = new TextDecoder().decode(M.filesUnder(input.out)['test-grand-piano/manifest.json']);
  const sha = core.sha1Hex('worship-rig ✓');
  // exsid-skeptic: the ids of non-Latin names (NFKD, \p{L}, the name hash) are the same in the page as in Node
  const NAMES = ['ピアノ', '钢琴', 'Рояль', 'Großer Flügel', 'Piano 钢琴', '🎹', 'Bösendorfer', 'Flügel'];
  const ids = [...NAMES, ...NAMES.map((n) => n.normalize('NFD'))].map((n) => core.idCandidates(n));
  const badOut = await imp.checkOutDir(`${input.repoRoot}/app/samples/x`);
  return JSON.parse(JSON.stringify({ parsed, scan, result, events, written, manifest, sha, ids, badOut, violations: A.violations.length }));
}
