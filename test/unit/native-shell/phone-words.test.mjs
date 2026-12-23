// The Windows app's copy of the phone's pages (native/windows/ci/phone-words.mjs): "the PC" wherever a person reads "the
// Mac", and not one name in the code changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pcWords, rewrite } from '../../../native/windows/ci/phone-words.mjs';

const REMOTE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../app/remote');
const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
  ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
/** Comments out: what is left can be read by a person or by the engine. */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('every text says the PC, and the scripts still parse', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-words-'));
  try {
    fs.cpSync(REMOTE, dir, { recursive: true });
    const changed = rewrite(dir);
    assert.ok(changed.length >= 8, String(changed.length));
    const left = [];
    for (const f of files(dir)) {
      const s = fs.readFileSync(f, 'utf8');
      for (const l of code(s).split('\n')) if (/\bMac\b/.test(l)) left.push(`${path.basename(f)}: ${l.trim().slice(0, 120)}`);
      if (f.endsWith('.js')) {
        const m = `${f.slice(0, -3)}.mjs`; // the pages' scripts are modules
        fs.renameSync(f, m);
        execFileSync(process.execPath, ['--check', m]);
      }
    }
    // what stays is code: the browser's name, a selector of the app's own page
    assert.deepEqual(left.filter((l) => !/\/Mac\|iPhone/.test(l) && !/aria-label="This Mac"/.test(l)), []);
    assert.deepEqual(rewrite(dir), [], 'twice is once');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phrases only', () => {
  assert.equal(pcWords('macLimited /Mac|iPhone/ This Mac Macintosh'), 'macLimited /Mac|iPhone/ This Mac Macintosh');
  assert.equal(pcWords('Enter the code shown in Settings › Mac › Remote on the Mac.'), 'Enter the code shown in Settings › PC › Remote on the PC.');
  assert.equal(pcWords('The Mac’s sound has stopped.'), 'The PC’s sound has stopped.');
});
