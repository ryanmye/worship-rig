// Lane RELFINAL: the repository is public, so no tracked text file may carry an absolute macOS home path
// (`/Users/<account>/…`), which names the account of whoever wrote it. Review notes and lane docs had picked some up
// (scratch folders, worktrees). Write a repo-relative path, `~/…` for a user folder, or a placeholder (`<scratch>/`).
// Rule wording stays legal: `/Users/` alone, `/Users/<account>/…` and `/Users` with no name segment and slash.
// Test fixtures use the made-up accounts in FIXTURE_ACCOUNTS; add a name there only for an invented account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SELF = 'test/unit/release/no-home-paths.test.mjs'; // its own examples below are made-up paths

/** Invented account names the test fixtures and examples use (never a real account). */
export const FIXTURE_ACCOUNTS = new Set(['t', 'r', 'x', 'me', 'test', 'someone', 'other', 'ryan']);

// `/Users/<name>/` (any case: `/users/…` is the same folder on APFS), and the dashed form tools derive from a home
// path (`-Users-<name>-Documents-…`, e.g. a session folder name)
const SLASHED = /\/users\/([A-Za-z0-9._-]+)\//gi;
const DASHED = /-users-([A-Za-z0-9._]+)-/gi;

/**
 * The home-path hits in one line of text, as account names (fixture accounts excluded).
 * @param {string} line
 * @returns {string[]}
 */
export function homePathHits(line) {
  const out = [];
  for (const re of [SLASHED, DASHED]) {
    for (const m of line.matchAll(re)) if (!FIXTURE_ACCOUNTS.has(m[1].toLowerCase())) out.push(m[1]);
  }
  return out;
}

test('homePathHits: real-looking paths are caught, rule wording and fixtures are not', () => {
  for (const bad of ['`/Users/alice/Documents/x`', 'in /users/bob.smith/documents/…', 'file:///Users/c-d/a.wav',
    '/private/tmp/claude-501/-Users-alice-Documents-projects/s/']) {
    assert.ok(homePathHits(bad).length, `caught: ${bad}`);
  }
  for (const ok of ['no `/Users` paths', 'grep /Users/ over the files', '`/Users/<account>/…`', '/Users/<name>/x',
    "path: '/Users/ryan/Music/x'", '/Users/t/Music/Worship Rig', 'sampler:/Users/x', '%2FUsers%2Fbob%2F']) {
    assert.deepEqual(homePathHits(ok), [], `allowed: ${ok}`);
  }
});

test('no tracked text file carries an absolute macOS home path', (t) => {
  // git grep reads the working tree of tracked files; -I skips binaries. A coarse pattern, filtered below.
  const r = spawnSync('git', ['grep', '-nIiE', '/users/[a-z0-9._-]+/|-users-[a-z0-9._]+-'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26,
  });
  if (r.error || (r.status !== 0 && r.status !== 1)) {
    if (/not a git repository/.test(r.stderr || '')) return t.skip('not a git checkout');
    assert.fail(`git grep failed: ${r.error || r.stderr}`);
  }
  const bad = [];
  for (const l of r.stdout.split('\n')) {
    if (!l) continue;
    const m = /^(.*?):(\d+):(.*)$/.exec(l);
    if (m && m[1] !== SELF && homePathHits(m[3]).length) bad.push(`${m[1]}:${m[2]}`);
  }
  assert.deepEqual(bad, [], `absolute home paths (use a repo-relative path, ~/… or <scratch>/):\n${bad.join('\n')}`);
});
