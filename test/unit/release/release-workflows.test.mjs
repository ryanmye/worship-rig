// Lane N10 (MAC_CHECK "2.0 release checklist" B3): which refs can build or publish what. release.yml (Electron 1.x)
// must never run its build or release job for a v2.*+ tag, by any event; release-native.yml publishes only from a
// workflow_dispatch with publish ticked on a v2.* tag. GitHub Actions can't run here, so this evaluates the
// workflows' own tag filters and job `if:` expressions with a small evaluator for the subset they use (literals,
// context paths, !, ==, !=, &&, ||, parentheses, startsWith). Also: asset names vs 1.1's update check, and the
// release-notes body (tools/release/release-notes.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { mkdtempSync, symlinkSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  releaseBody, draftReason, notesCandidates, bundleVersionForTag, filesSection, absoluteLink,
} from '../../../tools/release/release-notes.mjs';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// js-yaml is not a direct dependency: it comes with electron-builder (package-lock), so it is there after `npm ci`
let yaml = null;
try {
  yaml = require('js-yaml');
} catch {
  yaml = null;
}
const noYaml = yaml ? false : 'js-yaml not installed (npm ci)';
const wf = (name) => yaml.load(read(`.github/workflows/${name}`));

// ---- a GitHub filter glob (the subset the tag filters use: *, ?, [..]) and an expression evaluator ---------------
function globMatch(pattern, s) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const j = pattern.indexOf(']', i);
      re += pattern.slice(i, j + 1);
      i = j;
    } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(s);
}

function evalExpr(src, ctx) {
  const s = src.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim();
  const toks = [];
  const re = /\s*(?:('(?:[^']|'')*')|(&&|\|\||==|!=|!|\(|\)|,)|([A-Za-z_][\w.-]*)|(\d+))/y;
  let m;
  let end = 0; // exec() resets lastIndex to 0 when it fails: keep the last good position
  while (end < s.length && (m = re.exec(s))) {
    end = re.lastIndex;
    if (m[1]) toks.push({ t: 'lit', v: m[1].slice(1, -1).replace(/''/g, "'") });
    else if (m[2]) toks.push({ t: m[2] });
    else if (m[3]) toks.push({ t: 'id', v: m[3] });
    else toks.push({ t: 'lit', v: Number(m[4]) });
  }
  assert.equal(end, s.length, `unparsed expression tail in: ${s}`);
  let i = 0;
  const peek = () => toks[i] && toks[i].t;
  const eat = (t) => { assert.equal(peek(), t, `expected ${t} in ${s}`); return toks[i++]; };
  // GitHub compares strings case-insensitively
  const loose = (a, b) => (typeof a === 'string' && typeof b === 'string'
    ? a.toLowerCase() === b.toLowerCase() : a === b);
  const truthy = (v) => !(v === false || v === null || v === undefined || v === '' || v === 0);
  const fns = {
    startsWith: (a, b) => String(a ?? '').toLowerCase().startsWith(String(b ?? '').toLowerCase()),
    success: () => true, always: () => true, cancelled: () => false, failure: () => false,
  };
  function primary() {
    const k = peek();
    if (k === '!') { i++; return !truthy(primary()); }
    if (k === '(') { i++; const v = or(); eat(')'); return v; }
    if (k === 'lit') return toks[i++].v;
    const id = eat('id').v;
    if (peek() === '(') {
      i++;
      const args = [];
      while (peek() !== ')') { args.push(or()); if (peek() === ',') i++; }
      eat(')');
      assert.ok(fns[id], `unknown function ${id}`);
      return fns[id](...args);
    }
    if (id === 'true') return true;
    if (id === 'false') return false;
    if (id === 'null') return null;
    return id.split('.').reduce((o, k2) => (o == null ? undefined : o[k2]), ctx);
  }
  function cmp() {
    let v = primary();
    while (peek() === '==' || peek() === '!=') {
      const op = toks[i++].t;
      const r = primary();
      v = op === '==' ? loose(v, r) : !loose(v, r);
    }
    return v;
  }
  function and() { let v = cmp(); while (peek() === '&&') { i++; const r = cmp(); v = truthy(v) ? r : v; } return v; }
  function or() { let v = and(); while (peek() === '||') { i++; const r = and(); v = truthy(v) ? v : r; } return v; }
  const v = or();
  assert.equal(i, toks.length, `trailing tokens in ${s}`);
  return truthy(v);
}

/** Does `event` start this workflow at all (the `on:` filters)? */
function triggers(w, event) {
  const on = w.on;
  if (!(event.name in on)) return false;
  if (event.name === 'push') {
    // path filters are taken as matched (they apply to branch pushes only, never to tags)
    const { tags, branches } = on.push || {};
    if (event.ref.startsWith('refs/tags/')) {
      return Boolean(tags) && tags.some((p) => globMatch(p, event.ref.slice('refs/tags/'.length)));
    }
    const b = event.ref.slice('refs/heads/'.length);
    return branches ? branches.some((p) => globMatch(p, b)) : !tags;
  }
  if (event.name === 'release') return (on.release.types || ['published']).includes(event.action);
  return true;
}

/** The jobs that would run for `event` (job-level `if:` plus `needs`; every needed job assumed green). */
function runningJobs(w, event) {
  if (!triggers(w, event)) return [];
  const ctx = {
    github: { event_name: event.name, ref: event.ref, ref_name: event.ref.replace(/^refs\/(tags|heads)\//, '') },
    inputs: event.inputs || {},
  };
  const ran = new Set();
  const order = Object.keys(w.jobs);
  for (let pass = 0; pass < order.length; pass++) {
    for (const name of order) {
      const job = w.jobs[name];
      const needs = [].concat(job.needs || []);
      if (ran.has(name) || !needs.every((n) => ran.has(n))) continue;
      if (job.if === undefined || evalExpr(String(job.if), ctx)) ran.add(name);
    }
  }
  return order.filter((n) => ran.has(n));
}

const tag = (t) => `refs/tags/${t}`;
const push = (ref) => ({ name: 'push', ref });
const rel = (t) => ({ name: 'release', action: 'published', ref: tag(t) });
const dispatch = (ref, inputs) => ({ name: 'workflow_dispatch', ref, inputs });

test('evaluator sanity: the subset behaves like GitHub', () => {
  const ctx = { github: { ref: 'refs/tags/v1.2.3', event_name: 'push' }, inputs: { dry_run: false } };
  assert.equal(evalExpr("startsWith(github.ref, 'refs/tags/V1.')", ctx), true); // case-insensitive, as GitHub
  assert.equal(evalExpr("${{ !startsWith(github.ref, 'refs/tags/') }}", ctx), false);
  assert.equal(evalExpr("github.event_name == 'push' && (inputs.dry_run == false || false)", ctx), true);
  assert.equal(evalExpr('inputs.publish == true', ctx), false);
  assert.equal(globMatch('v1.*', 'v1.1.2'), true);
  assert.equal(globMatch('v1.*', 'v10.0.0'), false);
  assert.equal(globMatch('v2.*', 'v2.0.0-beta.1'), true);
});

test('release.yml (Electron): no event on a v2.*+ tag builds or publishes anything', { skip: noYaml }, () => {
  const w = wf('release.yml');
  for (const t of ['v2.0.0', 'v2.0.0-beta.1', 'v2.1.0', 'v3.0.0', 'v10.0.0']) {
    assert.deepEqual(runningJobs(w, push(tag(t))), [], `push ${t}`);
    assert.deepEqual(runningJobs(w, rel(t)), [], `release published ${t}`);
    assert.deepEqual(runningJobs(w, dispatch(tag(t), { dry_run: false })), [], `dispatch on ${t}, dry_run off`);
    assert.deepEqual(runningJobs(w, dispatch(tag(t), { dry_run: true })), [], `dispatch on ${t}, dry run`);
  }
});

test('release.yml (Electron): 1.x releases work as before', { skip: noYaml }, () => {
  const w = wf('release.yml');
  assert.deepEqual(runningJobs(w, push(tag('v1.1.2'))), ['build', 'release']);
  assert.deepEqual(runningJobs(w, rel('v1.1.2')), ['build', 'release']);
  assert.deepEqual(runningJobs(w, dispatch(tag('v1.1.2'), { dry_run: false })), ['build', 'release']);
  assert.deepEqual(runningJobs(w, dispatch(tag('v1.1.2'), { dry_run: true })), ['build']);
  // a branch run is a dry run whatever dry_run says
  assert.deepEqual(runningJobs(w, dispatch('refs/heads/main', { dry_run: false })), ['build']);
  assert.deepEqual(runningJobs(w, push('refs/heads/main')), []);
});

test('release-native.yml: builds on v2.* tags and dispatch; publishes only on dispatch + publish + v2 tag',
  { skip: noYaml }, () => {
    const w = wf('release-native.yml');
    assert.deepEqual(runningJobs(w, push(tag('v1.1.2'))), [], 'a 1.x tag starts nothing');
    assert.deepEqual(runningJobs(w, rel('v2.0.0')), [], 'no release trigger');
    assert.deepEqual(runningJobs(w, push(tag('v2.0.0'))), ['mac', 'ipad'], 'tag push: build only');
    assert.deepEqual(runningJobs(w, push(tag('v2.0.0-beta.1'))), ['mac', 'ipad']);
    // the path-filtered dry run on v2-native (the release files changed): build only
    assert.deepEqual(runningJobs(w, push('refs/heads/v2-native')), ['mac', 'ipad']);
    assert.deepEqual(runningJobs(w, push('refs/heads/main')), []);
    assert.ok(w.on.push.paths.includes('.github/workflows/release-native.yml'));
    const off = { publish: false, latest: false };
    const on = { publish: true, latest: false };
    assert.deepEqual(runningJobs(w, dispatch('refs/heads/v2-native', off)), ['mac', 'ipad'], 'the dry run');
    assert.deepEqual(runningJobs(w, dispatch('refs/heads/v2-native', on)), ['mac', 'ipad'], 'publish on a branch');
    assert.deepEqual(runningJobs(w, dispatch('refs/heads/main', { publish: true, latest: true })), ['mac', 'ipad']);
    assert.deepEqual(runningJobs(w, dispatch(tag('v1.1.2'), on)), ['mac', 'ipad'], 'publish on a 1.x tag');
    assert.deepEqual(runningJobs(w, dispatch(tag('v2.0.0'), off)), ['mac', 'ipad'], 'tag, publish off');
    assert.deepEqual(runningJobs(w, dispatch(tag('v2.0.0'), on)), ['mac', 'ipad', 'release', 'intel'], 'the one way');
    // defaults are off
    assert.equal(w.on.workflow_dispatch.inputs.publish.default, false);
    assert.equal(w.on.workflow_dispatch.inputs.latest.default, false);
    // the release needs the macOS build (and with it the self-test), not the iPad archive
    assert.deepEqual([].concat(w.jobs.release.needs), ['mac']);
    assert.equal(w.jobs.ipad['continue-on-error'], true);
    // least privilege: only the release job can write
    assert.deepEqual(w.permissions, { contents: 'read' });
    // INTEL (D93): the Intel files come after the release and nothing waits for them
    assert.deepEqual([].concat(w.jobs.intel.needs), ['release']);
    for (const j of Object.values(w.jobs)) assert.ok(![].concat(j.needs || []).includes('intel'));
    for (const [n, j] of Object.entries(w.jobs)) {
      if (n !== 'release' && n !== 'intel') assert.equal(j.permissions, undefined, `${n} has no extra permissions`);
    }
  });

test('release-native.yml: asset names are the ones 1.1 update-check.js pickAsset offers', { skip: noYaml }, () => {
  const U = require('../../../update-check.js');
  const w = wf('release-native.yml');
  const uploads = w.jobs.mac.steps.filter((s) => String(s.uses || '').startsWith('actions/upload-artifact'))
    .map((s) => s.with.name);
  assert.ok(uploads.includes('Worship-Rig-arm64.dmg') && uploads.includes('Worship-Rig-arm64.zip'), uploads.join());
  const script = read('native/apple/scripts/package-release.sh');
  assert.match(script, /^arch=arm64$/m);
  assert.match(script, /^ {2}arm64\) NAME="Worship-Rig-arm64"; cpu=arm64; SUMS=SHA256SUMS;/m);
  assert.match(script, /^ {2}x64\) NAME="Worship-Rig-x64"; cpu=x86_64; SUMS=SHA256SUMS-x64;/m);
  const url = (n) => `https://github.com/${U.REPO}/releases/download/v2.0.0/${n}`;
  const assets = ['Worship-Rig-arm64.dmg', 'Worship-Rig-arm64.zip', 'SHA256SUMS', 'worship-rig-starter-library.json']
    .map((name) => ({ name, browser_download_url: url(name) }));
  assert.deepEqual(U.pickAsset(assets, 'arm64'), { name: 'Worship-Rig-arm64.dmg', url: url('Worship-Rig-arm64.dmg') });
  assert.equal(U.pickAsset(assets, 'x64'), null, 'before the Intel files are there, Intel 1.1 installs get the release page');
  const create = w.jobs.release.steps.find((s) => s.name === 'Create the release').run;
  for (const f of ['assets/Worship-Rig-arm64.dmg', 'assets/Worship-Rig-arm64.zip', 'assets/Worship-Rig-arm64.files.gz',
    'docs/starter/worship-rig-starter-library.json']) assert.ok(create.includes(f), f);
  assert.match(create, /--verify-tag/);
  assert.match(create, /else kind=\(--prerelease\); fi/, 'pre-release for -rc / -beta tags');
});

test('release-intel.yml: builds and tests anywhere, attaches only when asked, to a v2 release, after the Intel self-test',
  { skip: noYaml }, () => {
    const w = wf('release-intel.yml');
    const attach = (inputs) => evalExpr(w.jobs.attach.if, { inputs });
    assert.equal(attach({ publish: true, tag: 'v2.6.0' }), true);
    for (const i of [{}, { publish: false, tag: 'v2.6.0' }, { publish: true, tag: '' }, { publish: true, tag: 'v1.1.2' }]) {
      assert.equal(attach(i), false, JSON.stringify(i));
    }
    assert.deepEqual([].concat(w.jobs.attach.needs), ['test']);
    assert.equal(w.jobs.test['runs-on'], 'macos-15-intel');
    assert.equal(w.on.workflow_dispatch.inputs.publish.default, false);
    assert.equal(w.on.workflow_call.inputs.publish.default, false);
    assert.deepEqual(w.permissions, { contents: 'read' });
    const run = w.jobs.attach.steps.map((s) => s.run || '').join('\n');
    assert.ok(!/release (create|edit|delete)|--latest|arm64|SHA256SUMS(?!-x64)/.test(run), 'adds files, nothing else');
    for (const [n, j] of Object.entries(w.jobs)) {
      if (n !== 'attach') assert.ok(!j.permissions && !/gh release/.test(JSON.stringify(j.steps)), n);
    }
  });

test('project.yml: the bundle versions come from MARKETING_VERSION / CURRENT_PROJECT_VERSION', { skip: noYaml }, () => {
  const p = yaml.load(read('native/apple/project.yml'));
  assert.match(String(p.settings.base.MARKETING_VERSION), /^\d+\.\d+\.\d+$/);
  for (const t of ['WorshipRig-macOS', 'WorshipRig-iPad']) {
    const props = p.targets[t].info.properties;
    assert.equal(props.CFBundleShortVersionString, '$(MARKETING_VERSION)', t);
    assert.equal(props.CFBundleVersion, '$(CURRENT_PROJECT_VERSION)', t);
  }
  // the workflow's sed reads the same number
  const m = /^ *MARKETING_VERSION: *"?([0-9][0-9.]*)"?/m.exec(read('native/apple/project.yml'));
  assert.equal(m[1], String(p.settings.base.MARKETING_VERSION));
});

test('release-notes: tag -> file and bundle version', () => {
  assert.deepEqual(notesCandidates('v2.0.0'), ['release-notes-2.0.0.md', 'release-notes-2.0.md']);
  assert.deepEqual(notesCandidates('v2.0.1'), ['release-notes-2.0.1.md']);
  assert.deepEqual(notesCandidates('v2.1.0-beta.1'),
    ['release-notes-2.1.0-beta.1.md', 'release-notes-2.1.0.md', 'release-notes-2.1.md']);
  assert.equal(bundleVersionForTag('v2.0.0-rc.2'), '2.0.0');
  assert.throws(() => bundleVersionForTag('2.0.0'));
  assert.throws(() => notesCandidates('v2.0'));
});

test('release-notes: banner, comments and Editor\'s notes go; links become absolute; drafts are named', () => {
  const md = [
    '> **Draft, not released** (Lane R). Ryan publishes it.',
    '> The "Editor\'s notes" at the end go before publishing.',
    '',
    'Intro with [a doc](../native/docs/X.md), [the site](https://example.org/a) and [a section](#install).',
    '',
    '### Install',
    'Use the dmg.',
    '<!-- Editor: file names to be settled. -->',
    '<!-- two',
    'lines -->',
    '### Editor\'s notes (delete before publishing)',
    '1. secret',
    '#### sub of editor',
    'more',
    '### After',
    'kept',
  ].join('\n');
  assert.match(draftReason(md), /banner/);
  const body = releaseBody(md, { repo: 'o/r', ref: 'v2.0.0', docPath: 'docs/release-notes-2.0.md' });
  assert.ok(!/Draft|Editor|secret|sub of editor|<!--/.test(body), body);
  assert.match(body, /^Intro with \[a doc\]\(https:\/\/github\.com\/o\/r\/blob\/v2\.0\.0\/native\/docs\/X\.md\)/);
  assert.match(body, /\(https:\/\/example\.org\/a\)/);
  assert.match(body, /\(#install\)/);
  assert.match(body, /### After\nkept\n$/);
  assert.equal(draftReason('Intro\n\n### Install\n'), '');
  assert.match(draftReason('Intro\n\n## Editor’s notes\n'), /Editor/);
  const sums = `${'a'.repeat(64)}  Worship-Rig-arm64.dmg\n${'b'.repeat(64)}  Worship-Rig-arm64.zip\n`;
  assert.match(filesSection(sums), /`Worship-Rig-arm64\.dmg`: `a{64}`\n- `Worship-Rig-arm64\.zip`: `b{64}`/);
});

test('release-notes: the real 2.0 notes yield a clean body', () => {
  const name = 'release-notes-2.0.md';
  const o = { repo: 'ryanmye/worship-rig', ref: 'v2.0.0', docPath: `docs/${name}` };
  const body = releaseBody(read(`docs/${name}`), o);
  assert.ok(body.length > 2000);
  assert.ok(!/Draft, not released|Editor's notes|<!--/.test(body));
  assert.match(body, /Worship-Rig-arm64\.dmg/);
  for (const [, href] of body.matchAll(/\]\(([^)\s]+)\)/g)) assert.match(href, /^(https:\/\/|#|mailto:)/, href);
});

// N10 skeptic F2: link rewriting never yields a URL outside github.com/<repo>/(blob|tree)/<ref>/
test('release-notes: links resolve inside the repository at the tag, or throw', () => {
  const o = { repo: 'o/r', ref: 'v2.0.0', docPath: 'docs/release-notes-2.0.md' };
  const B = 'https://github.com/o/r/blob/v2.0.0/';
  assert.equal(absoluteLink('patch-packs.md', o), `${B}docs/patch-packs.md`);
  assert.equal(absoluteLink('./patch-packs.md#a', o), `${B}docs/patch-packs.md#a`);
  assert.equal(absoluteLink('../native/apple/README.md', o), `${B}native/apple/README.md`);
  assert.equal(absoluteLink('/native/docs/X.md', o), `${B}native/docs/X.md`, 'root-relative = repo root');
  assert.equal(absoluteLink('..', o), 'https://github.com/o/r/tree/v2.0.0');
  assert.equal(absoluteLink('?x', o), `${B}docs/release-notes-2.0.md?x`);
  for (const h of ['https://example.org/a', '#install', 'mailto:a@b.c', '//cdn.example/x']) {
    assert.equal(absoluteLink(h, o), h);
  }
  assert.throws(() => absoluteLink('../../X.md', o), /outside the repository/);
  assert.throws(() => absoluteLink('/../X.md', o), /outside the repository/);
  assert.throws(() => releaseBody('[a](../../../a/b.md)\n', o), /outside the repository/);
});

// N10 skeptic F1: run through a symlinked path the CLI used to skip main() (empty stdout, exit 0), so --require-final
// passed a draft. It must refuse a draft and print the body however it is reached. RELFINAL: the real 2.0 notes are
// final now, so --require-final accepts them, and a draft copy in a --docs folder stands in for the refusal.
test('release-notes CLI: --require-final takes the final 2.0 notes, refuses a draft, also via a symlink', () => {
  const dir = mkdtempSync(join(tmpdir(), 'n10-notes-'));
  try {
    symlinkSync(ROOT, join(dir, 'repo'));
    const drafts = join(dir, 'drafts');
    mkdirSync(drafts);
    writeFileSync(join(drafts, 'release-notes-2.0.md'),
      '> **Draft, not released** (test).\n\n' + read('docs/release-notes-2.0.md'));
    const rel = 'tools/release/release-notes.mjs';
    for (const script of [join(ROOT, rel), join(dir, 'repo', rel)]) {
      const fin = spawnSync(process.execPath, [script, '--tag', 'v2.0.0', '--require-final'], { encoding: 'utf8' });
      assert.equal(fin.status, 0, `${script}: ${fin.stderr}`);
      assert.equal(fin.stderr, '');
      assert.ok(fin.stdout.length > 2000, `${script}: final body printed`);
      assert.ok(!/Draft, not released|Editor|<!--/.test(fin.stdout));
      const bad = spawnSync(process.execPath, [script, '--tag', 'v2.0.0', '--require-final', '--docs', drafts],
        { encoding: 'utf8' });
      assert.equal(bad.status, 1, `${script}: ${bad.stderr}`);
      assert.match(bad.stderr, /is not final/);
      assert.equal(bad.stdout, '');
      const pre = spawnSync(process.execPath, [script, '--tag', 'v2.0.0', '--repo', 'o/r', '--docs', drafts],
        { encoding: 'utf8' });
      assert.equal(pre.status, 0, pre.stderr);
      assert.ok(pre.stdout.length > 2000, `${script}: preview body printed`);
      assert.ok(!/Draft, not released/.test(pre.stdout));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// N10 skeptic F3/F4 (static: the script needs macOS; a stubbed run is in native/docs/reviews/N10.md)
test('package-release.sh: personal-content gate and the 480 MB line as build-lint draws it', () => {
  const sh = read('native/apple/scripts/package-release.sh');
  assert.match(sh, /^set -euo pipefail$/m);
  for (const ext of ['exs', 'caf', 'aif', 'aiff', 'm4a', 'wav', 'flac', 'sfz', 'aupreset', 'band', 'logicx']) {
    assert.ok(sh.includes(`-iname '*.${ext}'`), `bans *.${ext}`);
  }
  assert.match(sh, /git ls-files -z -- app docs/, 'bundled app/ and docs/ checked against git');
  assert.match(sh, /comm -13 "\$work\/tracked\.txt" "\$work\/bundled\.txt"/);
  assert.match(sh, /^MAX_MB=480$/m);
  assert.match(sh, /"\$app_kb" -gt \$\(\(MAX_MB \* 1024\)\)/, 'compares KB, as build-lint');
  // the bundled samples stay mp3, so the extension ban can't trip on them
  const exts = new Set(JSON.parse(read('app/samples/manifest.json')).instruments.map((i) => i.ext));
  assert.deepEqual([...exts], ['mp3'], 'bundled samples are mp3 only');
});

// N10 skeptic: no secret but GITHUB_TOKEN, and `latest` reaches gh only through the input
test('release workflows: GITHUB_TOKEN only; --latest only when the latest input is ticked', { skip: noYaml }, () => {
  for (const f of ['release.yml', 'release-native.yml', 'release-intel.yml']) {
    const src = read(`.github/workflows/${f}`);
    const used = [...src.matchAll(/secrets\.([A-Za-z_][\w]*)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(used)], ['GITHUB_TOKEN'], f);
    assert.ok(!/pull_request_target|workflow_run|repository_dispatch/.test(src), `${f}: no foreign triggers`);
  }
  const w = wf('release-native.yml');
  const create = w.jobs.release.steps.find((s) => s.name === 'Create the release');
  assert.equal(create.env.LATEST, '${{ inputs.latest }}');
  assert.equal((create.run.match(/--latest(?!=false)/g) || []).length, 1);
  // n9-skeptic S1: latest ticked → latest; a plain vX.Y.Z → a full release, not latest; anything else → pre-release.
  // RELPREP: latest ticked on an -rc / -beta tag → refused (exit 1), in `release` and before the build in `mac`.
  assert.match(create.run, /elif \[ "\$LATEST" = true \]; then kind=\(--prerelease=false --latest\)\n/);
  assert.match(create.run, /elif \[\[ "\$GITHUB_REF_NAME" =~ \^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$ \]\]; then kind=\(--prerelease=false --latest=false\)\n/);
  assert.match(create.run, /else kind=\(--prerelease\); fi/);
  // run the workflow's own if … fi chain in bash (every line from `if [ "$LATEST"` to the `fi` that closes it, so a
  // branch body on its own line is run too, not filtered out)
  const lines = create.run.split('\n');
  const from = lines.findIndex((l) => /^\s*if \[ "\$LATEST" = true \]/.test(l));
  const to = lines.findIndex((l, i) => i > from && /(^|;\s*)fi\s*$/.test(l.trim()));
  assert.ok(from >= 0 && to > from, 'the kind chain is found');
  const runBash = (script, env) => spawnSync('bash', ['-c', script],
    { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const kindOf = (tag, latest) => {
    const r = runBash(`${lines.slice(from, to + 1).join('\n')}\necho "\${kind[*]}"`,
      { LATEST: String(latest), GITHUB_REF_NAME: tag });
    return r.status === 0 ? r.stdout.trim() : `exit ${r.status}: ${r.stdout.trim()}`;
  };
  for (const t of ['v2.0.0', 'v2.0.1', 'v2.10.3']) {
    assert.equal(kindOf(t, true), '--prerelease=false --latest', t);
    assert.equal(kindOf(t, false), '--prerelease=false --latest=false', t);
  }
  for (const t of ['v2.1.0-rc.1', 'v2.0.0-beta.2', 'v2.0', 'nightly']) {
    assert.equal(kindOf(t, false), '--prerelease', t);
    assert.match(kindOf(t, true), /^exit 1: ::error title=latest::/, `${t}: latest refused`);
  }
  // the same refusal before the 75-minute build: the mac job's guard step, run in bash
  const guard = w.jobs.mac.steps.find((s) => s.name === 'Latest only on a plain vX.Y.Z tag');
  assert.ok(guard, 'mac job has the latest guard');
  assert.equal(guard.if, "${{ inputs.publish && inputs.latest && startsWith(github.ref, 'refs/tags/v2.') }}");
  const guardOk = (tag) => runBash(guard.run, { GITHUB_REF_NAME: tag }).status === 0;
  for (const t of ['v2.0.0', 'v2.10.3']) assert.ok(guardOk(t), t);
  for (const t of ['v2.1.0-rc.1', 'v2.0.0-beta.2']) assert.ok(!guardOk(t), t);
  for (const [n, j] of Object.entries(w.jobs)) {
    if (n === 'release' || n === 'intel') continue;
    for (const s of j.steps) assert.ok(!/gh release|--latest/.test(s.run || ''), `${n}: ${s.name} touches no release`);
  }
});
