// Full remote page (REMOTE-FULL §4.10, §4.12, O3; §9 steps 4–5): the browser floor and the static route's rules,
// checked on the files. The whole module graph of app/remote/full/boot.js (main.js, then the v6 views) parses as
// ES2022 modules (a subset of what Safari / iOS 17.5 parses) and uses none of the APIs that came after Safari 17.5;
// no module of it lives where the static route never serves (the engine, worklets, the native bridge and glue,
// samples); the index has nothing inline (its CSP is script-src 'self') and names only files that exist; the detector
// is ES5 (it must run on any phone to send it to the right page).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const APP = path.join(ROOT, 'app');
const rel = (p) => path.relative(APP, p).split(path.sep).join('/');

/** Every module reachable from `entry` by static and literal dynamic imports. */
function graph(entry) {
  const seen = new Map();
  const todo = [entry];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    const ast = acorn.parse(src, { ecmaVersion: 2022, sourceType: 'module' }); // throws on anything newer
    seen.set(file, src);
    const specs = [];
    (function walk(n) {
      if (!n || typeof n.type !== 'string') return;
      if ((n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration')
        && n.source) specs.push(n.source.value);
      if (n.type === 'ImportExpression' && n.source.type === 'Literal') specs.push(n.source.value);
      for (const k of Object.keys(n)) {
        const v = n[k];
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object' && typeof v.type === 'string') walk(v);
      }
    })(ast);
    for (const s of specs) {
      assert.ok(s.startsWith('./') || s.startsWith('../'), `${rel(file)}: bare import ${s} (no bundler)`);
      todo.push(path.resolve(path.dirname(file), s));
    }
  }
  return seen;
}

// After Safari 17.5 [U: versions from MDN / WebKit release notes, checked against the Safari 18.x notes]: these
// would throw or be undefined on iOS 17.5.
const NEWER_APIS = [
  [/\bPromise\.try\b/, 'Promise.try (Safari 18.2)'],
  [/\bRegExp\.escape\b/, 'RegExp.escape (Safari 18.2)'],
  [/\b(?:fromBase64|toBase64|fromHex|toHex)\s*\(/, 'Uint8Array base64 / hex (Safari 18.2)'],
  [/\bMath\.sumPrecise\b/, 'Math.sumPrecise'],
  [/\bError\.isError\b/, 'Error.isError'],
  [/\bURL\.parse\s*\(/, 'URL.parse (Safari 18)'],
  [/\bIterator\.(?:from|prototype)\b/, 'Iterator helpers (Safari 18.4)'],
  [/\.(?:keys|values|entries)\(\)\s*\.(?:map|filter|take|drop|flatMap|reduce|toArray|forEach|some|every|find)\(/,
    'Iterator helpers on an iterator (Safari 18.4)'],
  [/\bscheduler\.(?:postTask|yield)\b/, 'scheduler (no Safari)'],
  [/\bnavigator\.wakeLock\b(?![^;\n]*\?)/, 'Screen Wake Lock needs a secure context (http:// on the LAN has none)'],
];
// what the static route never serves (REMOTE-FULL §4.10; remote_static.cpp kDenied)
const DENIED = ['js/engine/', 'js/worklets/', 'js/engine-bridge/', 'js/native-shell/', 'js/native-mini/', 'samples/'];

test('the full page’s module graph: ES2022 modules, nothing past Safari 17.5, nothing the route refuses', () => {
  // boot.js (index.html's one script) → main.js → … → views.js (a literal dynamic import) → the v6 views (steps 6–7)
  const g = graph(path.join(APP, 'remote/full/boot.js'));
  assert.ok(g.size >= 100, `${g.size} modules`); // the core, store.js and its shared/ modules, the v6 views
  const files = [...g.keys()].map(rel);
  for (const f of ['remote/full/boot.js', 'remote/full/main.js', 'remote/full/transport.js',
    'remote/full/remote-store.js', 'remote/full/remote-controller.js', 'remote/full/remote-engine.js', 'remote/full/shell.js', 'js/store.js',
    'js/shared/remote-ops.js', 'remote/full/views.js', 'js/views/v6/perform.js', 'js/views/v6/edit/edit.js',
    'js/views/v6/chart/chart.js', 'js/views/components/eq-keyboard.js']) {
    assert.ok(files.includes(f), f);
  }
  for (const [file, src] of g) {
    const r = rel(file);
    assert.ok(!r.startsWith('..'), `${r}: outside app/`);
    assert.ok(/\.js$/.test(r), `${r}: the route serves .js modules`);
    for (const d of DENIED) assert.ok(!r.startsWith(d), `${r}: the static route never serves ${d}`);
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''); // comments may name them
    for (const [re, what] of NEWER_APIS) assert.ok(!re.test(code), `${r}: ${what}`);
  }
});

test('the full index: no inline script or handler (CSP script-src \'self\'); every /v/%RIG_BUILD%/ file exists', () => {
  const html = fs.readFileSync(path.join(APP, 'remote/full/index.html'), 'utf8');
  const noComments = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of noComments.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /\bsrc=/, 'scripts come from files');
    assert.equal(m[2].trim(), '');
  }
  assert.doesNotMatch(noComments, /\son[a-z]+=/i, 'no inline handlers');
  assert.doesNotMatch(noComments, /<style\b/i, 'styles from files (style-src allows inline, but keep it in one place)');
  const refs = [...noComments.matchAll(/"\/v\/%RIG_BUILD%\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('remote/full/boot.js') && refs.includes('remote/full/remote.css'), refs.join(', '));
  for (const r of refs) assert.ok(fs.existsSync(path.join(APP, r)), r);
});

test('the detector is ES5, inline, keeps the fragment and sends light-dark() + module browsers to /full/', () => {
  const html = fs.readFileSync(path.join(APP, 'remote/detect.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  acorn.parse(scripts[0], { ecmaVersion: 5, sourceType: 'script' });
  assert.match(scripts[0], /CSS\.supports\('color', 'light-dark\(#000, #fff\)'\)/);
  assert.match(scripts[0], /'noModule' in document\.createElement\('script'\)/);
  assert.match(scripts[0], /location\.replace\(to\)/);
  assert.match(scripts[0], /'\/full\/' : '\/basic\/'\) \+ hash/);
  assert.ok(Buffer.byteLength(html) < 4096, 'tiny');
});
