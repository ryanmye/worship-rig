// Lane small2: what the native (Mac / iPad) app must carry and say, checked on Linux because Xcode only runs in CI.
// LIC-F1 (lic-skeptic Q4): LICENSE, LICENSES.md and every shipped third-party licence text go into both bundles
// (native/apple/scripts/stage-licenses.sh, project.yml build/Licenses, package-release.sh --check).
// Engine version: native/VERSION is the one 2.x version; the core's CMake, project.yml and the release workflow agree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync, mkdtempSync, mkdirSync, existsSync, appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const STAGE = join(ROOT, 'native/apple/scripts/stage-licenses.sh');
const stage = (...args) => spawnSync('bash', [STAGE, ...args], { encoding: 'utf8' });

let yaml = null;
try {
  yaml = require('js-yaml'); // via electron-builder (package-lock), as release-workflows.test.mjs
} catch {
  yaml = null;
}
const noYaml = yaml ? false : 'js-yaml not installed (npm ci)';

/** The licence-text paths LICENSES.md's "Third-party code" table names, split into shipped / not shipped rows. */
function tableRows() {
  const md = read('LICENSES.md');
  const sec = md.split(/^## /m).find((s) => s.startsWith('Third-party code\n'));
  assert.ok(sec, 'LICENSES.md has a "## Third-party code" section');
  const rows = sec.split('\n').filter((l) => l.startsWith('|')).slice(2);
  return rows.map((l) => {
    const c = l.replace(/\r$/, '').split('|').map((x) => x.trim());
    const last = c[c.length - 1] === '' ? c[c.length - 2] : c[c.length - 1]; // the closing pipe is optional
    const files = [...last.matchAll(/`([^`]+)`/g)].map((m) => m[1]); // small2-skeptic: every backticked path
    return { code: c[1], files, shipped: !/not shipped/.test(c[1]) };
  });
}

test('stage-licenses --list: LICENSE, LICENSES.md and every shipped row of the table, nothing else', () => {
  const r = stage('--list');
  assert.equal(r.status, 0, r.stderr);
  const list = r.stdout.trim().split('\n');
  const rows = tableRows();
  assert.ok(rows.length >= 10, `${rows.length} rows`);
  const shipped = rows.filter((x) => x.shipped);
  for (const x of shipped) assert.ok(x.files.length, `shipped row names a licence file: ${x.code}`);
  assert.deepEqual(list, ['LICENSE', 'LICENSES.md', ...shipped.flatMap((x) => x.files)]);
  for (const p of list) assert.ok(existsSync(join(ROOT, p)), p);
  // the brief's examples, both ways
  for (const p of ['native/core/third_party/chromium/LICENSE', 'native/core/src/num/llvm_libc/LICENSE.TXT',
    'native/core/src/num/LICENSE.arm-optimized-routines', 'native/core/src/hostkit/LICENSE.unicode',
    'native/core/third_party/qrcodegen/LICENSE', 'native/core/src/num/LICENSE.fdlibm',
    'native/core/third_party/chromium/NOTICE.webaudio',
    'native/core/third_party/dr_libs/LICENSE']) assert.ok(list.includes(p), p);
  assert.ok(!list.some((p) => /doctest|miniaudio|acorn/.test(p)), 'test / dev-host code is not shipped');
  // LICENSE carries the PolyForm Required Notice (D38)
  assert.match(read('LICENSE'), /^Required Notice: Copyright Ryan Ye/);
});

test('stage-licenses: stage, --check passes; a missing, changed or stale file fails; a foreign dir is kept', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'rig-lic-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dir = join(tmp, 'Licenses');
  let r = stage(dir);
  assert.equal(r.status, 0, r.stderr);
  r = stage('--check', dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\d+ licence files present/);
  // re-staging replaces its own folder (stale files go)
  writeFileSync(join(dir, 'stale.txt'), 'x');
  assert.equal(stage(dir).status, 0);
  assert.ok(!existsSync(join(dir, 'stale.txt')));

  appendFileSync(join(dir, 'native/core/third_party/yyjson/LICENSE'), '\n');
  r = stage('--check', dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /differs from the checkout: .*yyjson\/LICENSE/);
  assert.equal(stage(dir).status, 0);
  rmSync(join(dir, 'LICENSES.md'));
  r = stage('--check', dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing from .*: LICENSES\.md/);
  assert.equal(stage('--check', join(tmp, 'nowhere')).status, 1);

  const foreign = join(tmp, 'foreign');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'keep.txt'), 'x');
  r = stage(foreign);
  assert.equal(r.status, 1);
  assert.ok(existsSync(join(foreign, 'keep.txt')), 'a folder it did not make is never deleted');
  assert.equal(stage().status, 2);
  assert.equal(stage('--check').status, 2);
});

test('stage-licenses: the table parser takes rows the other session may add (small2-skeptic)', (t) => {
  // a scratch checkout: the script finds the repo root from its own path
  const tmp = mkdtempSync(join(tmpdir(), 'rig-lic-parse-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  mkdirSync(join(tmp, 'native/apple/scripts'), { recursive: true });
  writeFileSync(join(tmp, 'native/apple/scripts/stage-licenses.sh'), read('native/apple/scripts/stage-licenses.sh'));
  for (const f of ['LICENSE', 'a/LICENSE', 'b/LICENSE', 'b/NOTICE', 'c/LICENSE']) {
    mkdirSync(join(tmp, dirname(f)), { recursive: true });
    writeFileSync(join(tmp, f), f);
  }
  const md = (rows) => ['# x', '', '## Third-party code', '', 'Text.', '', '| Code | Where | Licence | Licence text |',
    '|:---|---|---|---:|', ...rows, '', '## Next', '', '| Code | x | y | `nope/LICENSE` |', ''].join('\n');
  const list = () => spawnSync('bash', [join(tmp, 'native/apple/scripts/stage-licenses.sh'), '--list'],
    { encoding: 'utf8' });
  writeFileSync(join(tmp, 'LICENSES.md'), md([
    '| A | `a/` | MIT | `a/LICENSE` |',
    '| B, two notices, CRLF | `b/` | BSD | `b/LICENSE` and `b/NOTICE` |\r',
    '| C, no closing pipe | `c/` | MIT | `c/LICENSE`',
    '| D (tests only, not shipped) | `d/` | MIT | `d/LICENSE` |',
  ]));
  let r = list();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), ['LICENSE', 'LICENSES.md', 'a/LICENSE', 'b/LICENSE', 'b/NOTICE',
    'c/LICENSE']);
  // a shipped row without a file, or naming a file that is not there, fails loudly
  writeFileSync(join(tmp, 'LICENSES.md'), md(['| E | `e/` | MIT | in the file |']));
  r = list();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a shipped row names no licence file: \| E /);
  writeFileSync(join(tmp, 'LICENSES.md'), md(['| F | `f/` | MIT | `f/LICENSE` |']));
  r = list();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /names f\/LICENSE, which is not in the checkout/);
});

test('project.yml: both apps copy build/Licenses as a folder resource; build-core.sh stages it first', { skip: noYaml },
  () => {
    const p = yaml.load(read('native/apple/project.yml'));
    for (const t of ['WorshipRig-macOS', 'WorshipRig-iPad']) {
      const srcs = p.targets[t].sources;
      const lic = srcs.find((s) => s.path === 'build/Licenses');
      assert.ok(lic, `${t} has build/Licenses`);
      assert.equal(lic.type, 'folder', t);
      assert.equal(lic.buildPhase, 'resources', t);
      assert.ok(!lic.optional, `${t}: not optional, so a missing staging step fails the build`);
      // same shape as the app/ and docs/ folder references
      const app = srcs.find((s) => s.path === '../../app');
      assert.equal(app.type, lic.type);
    }
    const bc = read('native/apple/scripts/build-core.sh');
    const iStage = bc.indexOf('stage-licenses.sh" "$out/Licenses"');
    assert.ok(iStage > 0, 'build-core.sh stages build/Licenses');
    assert.ok(iStage < bc.indexOf('build_slice "$mac"'), 'before the (long) core build');
  });

test('package-release.sh and release-native.yml check the notices in the built apps', () => {
  const pr = read('native/apple/scripts/package-release.sh');
  assert.match(pr, /stage-licenses\.sh" --check "\$res\/Licenses"/);
  const wf = read('.github/workflows/release-native.yml');
  assert.match(wf, /stage-licenses\.sh --check "\$app\/Licenses"/, 'the iPad archive (Licenses/ at the bundle root)');
});

test('native/VERSION is the one 2.x version: project.yml, CMake, the release workflow and package-release agree',
  () => {
    const v = read('native/VERSION');
    assert.match(v, /^\d+\.\d+\.\d+\n$/, 'X.Y.Z and one newline');
    const ver = v.trim();
    const m = /^ *MARKETING_VERSION: *"?([0-9][0-9.]*)"?/m.exec(read('native/apple/project.yml'));
    assert.equal(m[1], ver, 'project.yml MARKETING_VERSION = native/VERSION (MAC_CHECK step 7)');
    const cm = read('native/core/CMakeLists.txt');
    assert.match(cm, /file\(STRINGS "\$\{CMAKE_CURRENT_SOURCE_DIR\}\/\.\.\/VERSION" RIG_VERSION/);
    assert.match(cm, /project\(rig_core VERSION \$\{RIG_VERSION\}/);
    assert.match(cm, /MARKETING_VERSION/, 'CMake configure refuses a project.yml that disagrees');
    assert.match(read('native/core/src/api/rig_engine.cpp'), /"worship-rig-core " RIG_VERSION " \(" RIG_GIT_DESCRIBE/);
    const wf = read('.github/workflows/release-native.yml');
    assert.match(wf, /native\/VERSION/);
    assert.match(read('native/apple/scripts/package-release.sh'), /\$here\/\.\.\/VERSION/);
    assert.ok(!/return "[^"]*skeleton/.test(read('native/core/src/api/rig_engine.cpp')), 'no T00 skeleton version');
  });

test('release-native.yml Version step: VERSION / project.yml / tag mismatches fail before the build', () => {
  const wf = read('.github/workflows/release-native.yml');
  const step = /- name: Version\n {8}id: version\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(wf);
  assert.ok(step, 'Version step found');
  const script = step[1].replace(/^ {10}/gm, '');
  const run = (ver, yml, ref, refName) => {
    const tmp = mkdtempSync(join(tmpdir(), 'rig-ver-'));
    try {
      mkdirSync(join(tmp, 'native/apple'), { recursive: true });
      writeFileSync(join(tmp, 'native/VERSION'), ver);
      writeFileSync(join(tmp, 'native/apple/project.yml'), `settings:\n  base:\n    MARKETING_VERSION: "${yml}"\n`);
      const out = join(tmp, 'out');
      writeFileSync(out, '');
      const r = spawnSync('bash', ['-e', '-c', script], {
        cwd: tmp, encoding: 'utf8',
        env: { ...process.env, GITHUB_REF: ref, GITHUB_REF_NAME: refName, GITHUB_OUTPUT: out },
      });
      return { status: r.status, out: readFileSync(out, 'utf8'), err: r.stdout + r.stderr };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
  let r = run('2.0.0\n', '2.0.0', 'refs/heads/v2-native', 'v2-native');
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^expect=$/m);
  r = run('2.0.0\n', '2.0.0', 'refs/tags/v2.0.0-rc.1', 'v2.0.0-rc.1');
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^expect=2\.0\.0$/m);
  r = run('2.0.1\n', '2.0.0', 'refs/heads/v2-native', 'v2-native');
  assert.equal(r.status, 1);
  assert.match(r.err, /native\/VERSION is 2\.0\.1 but project\.yml MARKETING_VERSION is 2\.0\.0/);
  r = run('2.0.0\n', '2.0.0', 'refs/tags/v2.0.1', 'v2.0.1');
  assert.equal(r.status, 1);
});
