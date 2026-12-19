// Lane N6b: the importer page's module whitelist is one list everywhere: the core's import graph in a page (core.mjs
// and what it imports, plus buffer-shim.mjs and sha1.mjs), native/apple/scripts/stage-exs.sh (what the Mac app
// bundles as Resources/exs), RigSchemeHandler.exsModules (what rig://app/exs/ serves), core-browser.test.mjs's
// PAGE_MODULES (N6a's browser check), and what app/js/native-exs/exs-host.js imports. Plus the build wiring:
// project.yml's folder reference, build-core.sh staging it, package-release.sh checking it, check.sh exporting
// tools/exs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sorted = (xs) => [...xs].sort();

/** Relative imports of a tools/exs module, transitively. */
function closure(start) {
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const src = read(`tools/exs/${name}`);
    for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)) {
      assert.ok(m[1].startsWith('./'), `${name} imports ${m[1]}: a page has no Node modules`);
      visit(m[1].slice(2));
    }
  };
  visit(start);
  return seen;
}

test('one module list: the core\'s page graph = stage-exs.sh = RigSchemeHandler.exsModules = core-browser', () => {
  const graph = new Set([...closure('core.mjs'), ...closure('buffer-shim.mjs'), ...closure('sha1.mjs')]);
  const script = path.join(ROOT, 'native/apple/scripts/stage-exs.sh');
  const staged = spawnSync('bash', [script, '--list'], { encoding: 'utf8' });
  assert.equal(staged.status, 0, staged.stderr);
  const stage = staged.stdout.trim().split('\n');
  assert.deepEqual(sorted(stage), sorted(graph));
  const swift = read('native/apple/Sources/Shared/RigSchemeHandler.swift');
  const m = /static let exsModules: Set<String> = \[([^\]]*)\]/.exec(swift);
  assert.ok(m, 'RigSchemeHandler.exsModules');
  assert.deepEqual(sorted([...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1])), sorted(graph));
  const cb = read('test/unit/exs/core-browser.test.mjs');
  const pm = /const PAGE_MODULES = \[([^\]]*)\]/.exec(cb);
  assert.deepEqual(sorted([...pm[1].matchAll(/'([^']+)'/g)].map((x) => `${x[1]}.mjs`)), sorted(graph));
  // the page imports only listed modules, by absolute /exs/ URL
  const host = read('app/js/native-exs/exs-host.js');
  const exs = [...host.matchAll(/from '\/exs\/([^']+)'/g)].map((x) => x[1]);
  assert.ok(exs.length >= 3);
  for (const n of exs) assert.ok(graph.has(n), n);
  for (const f of fs.readdirSync(path.join(ROOT, 'app/js/native-exs'))) {
    const src = read(`app/js/native-exs/${f}`);
    for (const x of src.matchAll(/from '([^']+)'/g)) {
      assert.match(x[1], /^(\.\/[a-z-]+\.js|\/exs\/[a-z0-9-]+\.mjs)$/, f);
    }
  }
});

test('build wiring: project.yml folder reference, build-core.sh stages it, package-release.sh checks it', () => {
  const yml = read('native/apple/project.yml');
  assert.match(yml, /- path: build\/exs\n\s+type: folder\n\s+buildPhase: resources/);
  assert.ok(!/- path: \.\.\/\.\.\/tools/.test(yml), 'tools/ itself is never a resource');
  assert.match(read('native/apple/scripts/build-core.sh'), /stage-exs\.sh" "\$out\/exs"/);
  assert.match(read('native/apple/scripts/package-release.sh'), /stage-exs\.sh" --check "\$res\/exs"/);
  const check = read('tools/mac/check.sh');
  assert.match(check, /EXPORT_PATHS="\$EXPORT_PATHS tools\/exs"/);
  assert.match(check, /RIG_EXS_DIR="\$exs_dir"/);
  // the page itself and its scripts are tracked app files (package-release.sh: every Resources/app file is in git)
  for (const f of ['app/exs-host.html', 'app/js/native-exs/exs-host.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)));
  }
  const html = read('app/exs-host.html');
  assert.match(html, /<script type="module" src="\.\/js\/native-exs\/exs-host\.js"><\/script>/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'self'/);
});

test('stage-exs.sh: stages exactly the list, --check refuses a stale or an extra file', () => {
  const T = fs.mkdtempSync(path.join(ROOT, '.probe-stage-exs-'));
  try {
    const run = (...a) => spawnSync('bash', [path.join(ROOT, 'native/apple/scripts/stage-exs.sh'), ...a],
      { encoding: 'utf8' });
    const dir = path.join(T, 'exs');
    assert.equal(run(dir).status, 0);
    assert.equal(run('--check', dir).status, 0);
    fs.appendFileSync(path.join(dir, 'core.mjs'), '\n');
    assert.equal(run('--check', dir).status, 1);
    assert.equal(run(dir).status, 0);
    fs.writeFileSync(path.join(dir, 'writer.mjs'), '');
    assert.equal(run('--check', dir).status, 1, 'nothing else from tools/exs ships');
    fs.mkdirSync(path.join(T, 'other'));
    fs.writeFileSync(path.join(T, 'other', 'x'), '');
    assert.equal(run(path.join(T, 'other')).status, 1, 'never replaces a folder it did not make');
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});
