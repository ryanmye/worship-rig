// INTEL (D93): tools/mac/rig-tests.sh, which runs the core's tests on GitHub's Intel Mac: every failing case in full, a
// real failure fails, a lost race is a warning, a crash is never taken for a pass. The binary is a stand-in that prints
// what doctest prints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SH = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../tools/mac/rig-tests.sh');
const BAR = '='.repeat(79);
const block = (name, text) => `${BAR}\n/x/tests/a.cpp:1:\nTEST SUITE: s\nTEST CASE:  ${name}\n\n${text}\n\n`;
const bad = (v) => `/x/tests/a.cpp:9: ERROR: CHECK( ${v} < 100 ) is NOT correct!\n  values: CHECK( 116 <  100 )`;
const end = (failed) => `${BAR}\n[doctest] test cases: 1 | 0 passed | ${failed} failed | 3 skipped\n`
  + `[doctest] assertions: 1 | 0 passed | ${failed} failed |\n[doctest] Status: ${failed ? 'FAILURE' : 'SUCCESS'}!\n`;
const NAME = 'what it costs: sixteen places, the drone';

/** first: the whole run's {out, rc}; again(n) → the n-th run of one case. */
function run(first, again = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-tests-'));
  const bin = path.join(dir, 'bin');
  [first, ...again].forEach((r, i) => fs.writeFileSync(path.join(dir, `out${i}`), r.out));
  const codes = [first, ...again].map((r) => r.rc).join(' ');
  fs.writeFileSync(bin, `#!/bin/bash\nd="$(dirname "$0")"; n=$(cat "$d/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$d/n"\n`
    + `echo "$*" >> "$d/args"; cat "$d/out$n"; c=(${codes}); exit "\${c[$n]}"\n`, { mode: 0o755 });
  const log = path.join(dir, 'core.txt');
  const r = spawnSync('bash', [SH, bin, log, '-tse=realtime,*cpu*'], { encoding: 'utf8' });
  const res = { rc: r.status, out: r.stdout, log: fs.readFileSync(log, 'utf8'),
    args: fs.readFileSync(path.join(dir, 'args'), 'utf8').trim().split('\n') };
  fs.rmSync(dir, { recursive: true, force: true });
  return res;
}
const FIRST = { out: block('fine', 'MESSAGE: a number') + block(NAME, bad('us')) + end(1), rc: 1 };
const FAIL = { out: block(NAME, bad('us')) + end(1), rc: 1 };
const PASS = { out: end(0), rc: 0 };

test('all pass: one run, no case text', () => {
  const r = run({ out: block('fine', 'MESSAGE: a number') + end(0), rc: 0 });
  assert.equal(r.rc, 0);
  assert.equal(r.args.length, 1);
  assert.doesNotMatch(r.out, /MESSAGE/);
});

test('a real failure: printed in full, run twice more by itself, fails', () => {
  const r = run(FIRST, [PASS, FAIL]);
  assert.equal(r.rc, 1);
  assert.match(r.out, /TEST CASE: {2}what it costs[^]*values: CHECK\( 116 < {2}100 \)/);
  assert.doesNotMatch(r.out, /TEST CASE: {2}fine/);
  assert.match(r.out, /::error [^\n]*again 1 of 2 times/);
  assert.equal(r.args[1], '-tc=what it costs: sixteen places\\, the drone', 'the comma does not split the filter');
  assert.match(r.log, /MESSAGE: a number[^]*---- again \(2\)/, 'the log has everything');
});

test('passes twice by itself: a warning with its text, not a failure', () => {
  const r = run(FIRST, [PASS, PASS]);
  assert.equal(r.rc, 0);
  assert.match(r.out, /ERROR: CHECK\( us < 100 \)/);
  assert.match(r.out, /::warning [^\n]*what it costs/);
});

test('a crash, no named case, or a filter that finds nothing is never a pass', () => {
  assert.equal(run({ out: block(NAME, bad('us')), rc: 139 }).rc, 1);
  assert.equal(run({ out: end(1), rc: 1 }).rc, 1);
  const none = { out: end(0).replace('test cases: 1', 'test cases: 0'), rc: 0 };
  assert.equal(run(FIRST, [none, none]).rc, 1);
});
