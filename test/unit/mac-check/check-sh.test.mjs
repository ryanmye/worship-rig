// Lane CHECKSH: tools/mac/check.sh's core stage against what the core's ctest suite needs. Found on the Mac mini
// (`check.sh --quick` at 7800d52: core 76 pass, 34 fail, none of them real):
//   1. the core stage built only rig_tests rig_render rig-golden rig_bench, so the 28 rig_hostkit_tests suites were
//      "Not Run" and the node tests that drive rig-hostkit / rig-remote-dev found no binary;
//   2. the export left out server.js, which four of those node tests require;
//   4. the engine's version string (and so the self-test's build stamp) took its sha from whatever git checkout held
//      the export (`--cache` inside a worktree: that worktree's HEAD), not from `--rev`.
// Each test here fails on the check.sh / CMakeLists.txt from before the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CHECK = read('tools/mac/check.sh');
const CORE_CMAKE = read('native/core/CMakeLists.txt');

/** The paths check.sh exports (every `EXPORT_PATHS="..."` assignment, `$EXPORT_PATHS` itself left out). */
function exportPaths() {
  const out = [];
  for (const m of CHECK.matchAll(/^EXPORT_PATHS="([^"]*)"/gm)) {
    for (const p of m[1].split(/\s+/)) if (p && p !== '$EXPORT_PATHS') out.push(p);
  }
  return out;
}
const exported = (rel, paths) => paths.some((p) => rel === p || rel.startsWith(`${p}/`));

/** The `add_test(...)` calls of a CMakeLists.txt, one string each (they span lines). */
function addTests(src) {
  const out = [];
  for (let at = src.indexOf('add_test('); at >= 0; at = src.indexOf('add_test(', at + 1)) {
    let depth = 0;
    let end = at;
    for (; end < src.length; ++end) {
      if (src[end] === '(') ++depth;
      else if (src[end] === ')' && --depth === 0) break;
    }
    out.push(src.slice(at, end + 1));
  }
  return out;
}

test('core stage: it builds every target the core\'s ctest commands and their environments run', () => {
  // the targets a test runs: its COMMAND when that is a target name, every $<TARGET_FILE:x> in it, and the ones in
  // the set_tests_properties ENVIRONMENT of the hostkit node tests (RIG_HOSTKIT_CLI, RIG_REMOTE_DEV)
  const targets = new Set();
  for (const t of addTests(CORE_CMAKE)) {
    const cmd = /COMMAND\s+(\S+)/.exec(t)[1];
    if (/^[A-Za-z_][\w-]*$/.test(cmd)) targets.add(cmd);
    for (const m of t.matchAll(/\$<TARGET_FILE:([\w-]+)>/g)) targets.add(m[1]);
  }
  for (const m of CORE_CMAKE.matchAll(/ENVIRONMENT "[A-Z_]+=\$<TARGET_FILE:([\w-]+)>"/g)) targets.add(m[1]);
  for (const t of ['rig_tests', 'rig_render', 'rig_hostkit_tests', 'rig-hostkit', 'rig-remote-dev']) {
    assert.ok(targets.has(t), `the parser found ${t} (it found ${[...targets].join(', ')})`);
  }
  // check.sh's core build line
  const build = /run_timeout 2400 "\$log" cmake --build "\$tree" -j "\$jobs" \\\n\s+--target ([^;]+);/.exec(CHECK);
  assert.ok(build, 'the core stage\'s cmake --build line');
  const built = build[1].trim().split(/\s+/);
  if (built.includes('core/all')) {
    // Ninja's per-directory target: everything native/core defines that is not EXCLUDE_FROM_ALL
    assert.ok(!/EXCLUDE_FROM_ALL/.test(CORE_CMAKE), 'no core target is left out of core/all');
    assert.match(CHECK, /-S "\$src\/native\/devhost" -B "\$tree" -G Ninja/, 'core/all is a Ninja target name');
    assert.match(read('native/devhost/CMakeLists.txt'),
      /add_subdirectory\(\$\{CMAKE_CURRENT_SOURCE_DIR\}\/\.\.\/core \$\{CMAKE_BINARY_DIR\}\/core\)/,
      'the core\'s binary dir in the devhost tree is core/');
  } else {
    const missing = [...targets].filter((t) => !built.includes(t));
    assert.deepEqual(missing, [],
      `check.sh's core stage builds ${built.join(' ')}; ctest also runs ${missing.join(' ')}`);
  }
});

/** Repo files a node test reads: its relative imports (transitively) and `path.join(<root>, '<literal>')` reads. */
function nodeClosure(starts) {
  const seen = new Set();
  const bare = [];
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    if (!/\.(m?js|cjs)$/.test(rel)) return;
    const file = path.join(ROOT, rel);
    const src = fs.readFileSync(file, 'utf8');
    const specs = [
      ...[...src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)].map((m) => m[1]),
      ...[...src.matchAll(/^\s*import\s+'([^']+)'/gm)].map((m) => m[1]),
      ...[...src.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]),
      ...[...src.matchAll(/\brequire\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]),
    ];
    for (const s of specs) {
      if (s.startsWith('node:')) continue;
      if (!s.startsWith('.')) {
        // a package from node_modules: the export has none (only `node` from PATH)
        if (!['fs', 'path', 'os', 'url', 'util', 'child_process', 'crypto', 'http', 'events'].includes(s)) {
          bare.push(`${rel}: ${s}`);
        }
        continue;
      }
      const target = path.relative(ROOT, path.resolve(path.dirname(file), s));
      if (fs.existsSync(path.join(ROOT, target))) visit(target);
    }
    // `path.join(root, 'server.js')`, `path.join(ROOT, 'app/samples/manifest.json')`: a literal under the repo root
    for (const m of src.matchAll(/\bpath\.(?:join|resolve)\(\s*(?:root|ROOT|repo|REPO)\s*,\s*'([^']+)'/g)) {
      const target = path.normalize(m[1]);
      if (fs.existsSync(path.join(ROOT, target))) visit(target);
    }
  };
  for (const s of starts) visit(s);
  return { files: [...seen].sort(), bare };
}

test('export: every repo file the core\'s node tests load is in EXPORT_PATHS (server.js too)', () => {
  // the node scripts ctest runs: ${RIG_REPO_ROOT}/<path>.mjs in add_test, gen-params.mjs, the golden driver's
  // compare.mjs (run_golden.cmake)
  const starts = new Set();
  for (const t of addTests(CORE_CMAKE)) {
    for (const m of t.matchAll(/\$\{RIG_REPO_ROOT\}\/([\w./-]+\.m?js)(?!\w)/g)) starts.add(m[1]);
    for (const m of t.matchAll(/\$\{CMAKE_CURRENT_SOURCE_DIR\}\/([\w./-]+\.m?js)(?!\w)/g)) {
      starts.add(`native/core/${m[1]}`);
    }
  }
  for (const m of read('native/core/cmake/run_golden.cmake').matchAll(/\$\{REPO\}\/([\w./-]+\.m?js)(?!\w)/g)) {
    starts.add(m[1]);
  }
  for (const s of ['test/unit/hostkit/parity.test.mjs', 'test/unit/remote/busv2-e2e.test.mjs',
    'native/core/tools/gen-params.mjs']) {
    assert.ok(starts.has(s), `the parser found ${s}`);
  }
  const { files, bare } = nodeClosure(starts);
  assert.ok(files.includes('server.js'), 'the parity tests require server.js');
  assert.deepEqual(bare, [], 'a node test the core runs imports a package (the export has no node_modules)');
  const paths = exportPaths();
  const missing = files.filter((f) => !exported(f, paths));
  assert.deepEqual(missing, [], `EXPORT_PATHS (${paths.join(' ')}) leaves out files the core's ctest loads`);
});

// ---- 4: the engine's git stamp follows the exported revision ------------------------------------------------------
const cmake = spawnSync('cmake', ['--version'], { encoding: 'utf8' });
const noCmake = cmake.status !== 0 && 'cmake not installed';
/** This process's environment without RIG_GIT_DESCRIBE (a caller's own must not decide the test), plus `env`. */
const envWith = (env) => {
  const e = { ...process.env };
  delete e.RIG_GIT_DESCRIBE;
  return { ...e, ...env };
};

/** native/core (no build dirs), native/contract (the instrument catalogue) and native/VERSION copied under `dir`,
 *  configured (tests off): the RIG_GIT_DESCRIBE it compiles rig_engine.cpp with. */
function stampOf(dir, env) {
  fs.mkdirSync(path.join(dir, 'native'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'native/core'), path.join(dir, 'native/core'), {
    recursive: true, filter: (s) => !/\/native\/core\/build[^/]*$/.test(s),
  });
  fs.cpSync(path.join(ROOT, 'native/contract'), path.join(dir, 'native/contract'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'native/VERSION'), path.join(dir, 'native/VERSION'));
  const b = path.join(dir, 'b');
  const r = spawnSync('cmake', ['-S', path.join(dir, 'native/core'), '-B', b, '-DRIG_BUILD_TESTS=OFF'], {
    encoding: 'utf8', env: envWith(env),
  });
  assert.equal(r.status, 0, `cmake configure: ${r.stderr}`);
  const cc = JSON.parse(fs.readFileSync(path.join(b, 'compile_commands.json'), 'utf8'));
  const e = cc.find((c) => c.file.endsWith('src/api/rig_engine.cpp'));
  return /-DRIG_GIT_DESCRIBE=\\?"([^"\\]*)\\?"/.exec(e.command)[1];
}

test('version stamp: a tree copied inside another checkout does not take that checkout\'s HEAD; '
  + 'RIG_GIT_DESCRIBE names it; check.sh passes --rev', { skip: noCmake, timeout: 120000 }, () => {
  // the METER review's case: `--cache <worktree>/.review-tmp/...` stamped the worktree's HEAD
  const dir = fs.mkdtempSync(path.join(ROOT, '.probe-checksh-ver-'));
  try {
    const plain = stampOf(path.join(dir, 'a'), {});
    assert.equal(plain, 'nogit', 'an export in a checkout\'s subfolder is not that checkout');
    assert.equal(stampOf(path.join(dir, 'b'), { RIG_GIT_DESCRIBE: 'abc1234' }), 'abc1234');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // check.sh: the exported revision's sha, for every cmake it runs (core stage and build-core.sh)
  assert.match(CHECK, /export RIG_GIT_DESCRIBE="\$sha7"/);
});

test('version stamp: a build in the checkout itself still stamps its HEAD', { skip: noCmake, timeout: 120000 }, (t) => {
  // only when ROOT is a checkout's top level: a tree extracted inside another checkout (a check.sh export under a
  // worktree's --cache) has a working `git rev-parse` too, and CMake rightly says nogit there (checksh-skeptic N2)
  const top = spawnSync('git', ['-C', ROOT, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0 || fs.realpathSync(top.stdout.trim()) !== fs.realpathSync(ROOT)) {
    t.skip('this tree is not a git checkout\'s top level');
    return;
  }
  const git = spawnSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  const b = fs.mkdtempSync(path.join(ROOT, '.probe-checksh-self-'));
  try {
    const r = spawnSync('cmake', ['-S', path.join(ROOT, 'native/core'), '-B', b, '-DRIG_BUILD_TESTS=OFF'], {
      encoding: 'utf8', env: envWith({}),
    });
    assert.equal(r.status, 0, r.stderr);
    const cc = JSON.parse(fs.readFileSync(path.join(b, 'compile_commands.json'), 'utf8'));
    const e = cc.find((c) => c.file.endsWith('src/api/rig_engine.cpp'));
    assert.match(e.command, new RegExp(`-DRIG_GIT_DESCRIBE=\\\\?"${git.stdout.trim()}\\\\?"`));
  } finally {
    fs.rmSync(b, { recursive: true, force: true });
  }
});

// ---- --src: an uncommitted tree has no sha, whatever the caller's environment says (checksh-skeptic N5) ----------
test('check.sh --src: cmake runs without RIG_GIT_DESCRIBE, even when the caller set one',
  { skip: process.platform === 'win32' && 'bash script', timeout: 120000 }, () => {
    const T = fs.mkdtempSync(path.join(ROOT, '.probe-checksh-src-'));
    try {
      // fake cmake and ninja first on PATH: cmake records what the core stage's configure saw and fails, so the run
      // stops there (nothing is built); `cmake --version` from the tools probe is not recorded
      const bin = path.join(T, 'bin');
      fs.mkdirSync(bin);
      const seen = path.join(T, 'seen.txt');
      fs.writeFileSync(path.join(bin, 'cmake'), `#!/bin/sh
if [ "$1" = "-S" ]; then printf '%s\\n' "\${RIG_GIT_DESCRIBE-<unset>}" >> "${seen}"; exit 1; fi
echo "cmake version 3.99.0"
`, { mode: 0o755 });
      fs.writeFileSync(path.join(bin, 'ninja'), '#!/bin/sh\necho 1.99.0\n', { mode: 0o755 });
      // the smallest tree --src accepts
      const tree = path.join(T, 'tree');
      fs.mkdirSync(path.join(tree, 'native/core'), { recursive: true });
      const r = spawnSync('bash', [path.join(ROOT, 'tools/mac/check.sh'), '--src', tree, '--stage', 'core',
        '--cache', path.join(T, 'cache'), '--out', path.join(T, 'out')], {
        encoding: 'utf8', env: envWith({ PATH: `${bin}:${process.env.PATH}`, RIG_GIT_DESCRIBE: 'deadbee' }),
      });
      assert.equal(r.status, 1, `the core stage fails at the fake configure\n${r.stdout}\n${r.stderr}`);
      assert.equal(fs.readFileSync(seen, 'utf8'), '<unset>\n');
    } finally {
      fs.rmSync(T, { recursive: true, force: true });
    }
  });

// Lane PL8 (skeptic S1): on GitHub Actions the page rows and the D39 gate are reported, not required. check.sh tells
// the app with RIG_SELFTEST_CI, "1" only when GITHUB_ACTIONS is exactly `true`; a Mac run must never relax them.
const ciFlag = (env) => {
  const fn = CHECK.match(/^selftest_ci_flag\(\) \{[^\n]*\}$/m);
  assert.ok(fn, 'check.sh defines selftest_ci_flag on one line');
  const r = spawnSync('bash', ['-c', `${fn[0]}\nselftest_ci_flag`],
    { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('PL8 S1: check.sh relaxes the page rows only on GitHub Actions (RIG_SELFTEST_CI)', () => {
  assert.equal(ciFlag({}), '0', 'a Mac run (no GITHUB_ACTIONS)');
  assert.equal(ciFlag({ GITHUB_ACTIONS: 'false' }), '0');
  assert.equal(ciFlag({ GITHUB_ACTIONS: '1' }), '0', 'only the value Actions sets');
  assert.equal(ciFlag({ GITHUB_ACTIONS: 'true' }), '1', 'CI');
  // the self-test launch passes it, from that function, and nothing else sets it
  assert.match(CHECK, /selftest_ci="\$\(selftest_ci_flag\)"/);
  assert.match(CHECK, /RIG_SELFTEST_CI="\$selftest_ci" "\$exe" --self-test/);
  assert.equal(CHECK.match(/RIG_SELFTEST_CI=/g).length, 2, 'set in the launch only (and echoed to the log)');
});
