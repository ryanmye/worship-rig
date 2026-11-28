// busv2-review round 3 N3-5: native/core/src/hostkit/remote_v2_names.inc is what gen_name_tables.py makes (Unicode
// 15.1, Python 3.13, pinned), and the generator refuses another Unicode version loudly. Skipped without python3 3.13.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const gen = `${root}native/core/tools/hostkit/gen_name_tables.py`;
const py = spawnSync('python3', ['-I', '-c', 'import sys,unicodedata;print(sys.version_info[:2]==(3,13),'
  + 'unicodedata.unidata_version)'], { encoding: 'utf8' });
const skip = py.status === 0 && py.stdout.trim() === 'True 15.1.0' ? false : 'needs python3 3.13 (Unicode 15.1)';

test('the committed name tables are the generator\'s output, byte for byte', { skip }, () => {
  const r = spawnSync('python3', ['-I', gen], { encoding: 'utf8', maxBuffer: 1 << 24 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, readFileSync(`${root}native/core/src/hostkit/remote_v2_names.inc`, 'utf8'));
});

test('another Unicode version fails loudly, writing nothing', { skip }, () => {
  const r = spawnSync('python3', ['-I', '-c', 'import runpy,sys,unicodedata;unicodedata.unidata_version="16.0.0";'
    + `runpy.run_path(${JSON.stringify(gen)}, run_name="__main__")`], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /needs Python 3\.13 with Unicode 15\.1\.0/);
  assert.equal(r.stdout, '');
});
