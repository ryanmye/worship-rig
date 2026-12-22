// Full remote views and layouts (REMOTE-FULL §4.5, §4.12, §4.13; §9 steps 6–7), the parts node can check without a
// browser (test/phase2/remote-full drives the rest end to end):
// - preload.js: its import scan finds exactly the static imports acorn finds over the page core and the views (so
//   the warm-up covers the graph), the CSS warm-up reaches every @import, and the limiter keeps to its width;
// - view-css.js: each sheet exists and carries the href / attribute the view's own loader uses;
// - theme.js: a theme's root url()s move under the build, and every file they name exists (the static route serves
//   only /v/<build>/…);
// - layout.js: the module table and the friendly / Mac-only lists are well formed;
// - remote-store.js (steps 6–7 changes): a control device's views see Lock (their read-only look), trusted none,
//   offline the Mac's; pending(); a value the store keeps as absent (muted:false) is sent as given;
// - views.js spyOn: missing members are recorded, functions keep their `this`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as acorn from 'acorn';
import { namedFiles, warmGraph, limiter, WARM_CONCURRENCY } from '../../../app/remote/full/preload.js';
import { VIEW_CSS } from '../../../app/remote/full/view-css.js';
import { rebaseCssUrls, cssUrls } from '../../../app/remote/full/theme.js';
import { createRemoteStore, RETRY_MS, TEXT_MS } from '../../../app/remote/full/remote-store.js';
import { mirrorState } from '../../../app/js/remote-host.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { THEMES } from '../../../app/js/shared/themes.js';
import { fakeClock, fakeStorage } from './full-fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const APP = path.join(ROOT, 'app');
const rel = (p) => path.relative(APP, p).split(path.sep).join('/');
const BASE = 'http://mac.local/v/b1/';
const urlOf = (r) => `${BASE}${r}`;
const fileOf = (u) => path.join(APP, decodeURIComponent(new URL(u).pathname.replace(/^\/v\/b1\//, '')));
/** fetch over app/ as the static route serves it at /v/b1/. */
const diskFetch = async (u) => {
  const f = fileOf(u);
  if (!fs.existsSync(f)) return { ok: false, status: 404, text: async () => '' };
  return { ok: true, status: 200, text: async () => fs.readFileSync(f, 'utf8') };
};

/** Static imports only (what a module loader fetches before running it), as acorn parses them. */
function staticGraph(entries) {
  const seen = new Set();
  const todo = [...entries];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const ast = acorn.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 2022, sourceType: 'module' });
    for (const n of ast.body) {
      if ((n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration')
        && n.source) todo.push(path.resolve(path.dirname(file), n.source.value));
    }
  }
  return seen;
}

test('preload: the warm-up’s scan finds exactly the static imports of the page core and of the views', async () => {
  const entries = ['remote/full/main.js', 'remote/full/views.js'];
  const want = new Set([...staticGraph(entries.map((e) => path.join(APP, e)))].map(rel));
  const got = await warmGraph(entries.map(urlOf), { fetch: diskFetch, limit: limiter(4) });
  assert.deepEqual(got.failed, []);
  const files = new Set(got.files.map((u) => rel(fileOf(u))));
  assert.deepEqual([...want].filter((f) => !files.has(f)), [], 'missed');
  assert.deepEqual([...files].filter((f) => !want.has(f)), [], 'fetched beyond the graph (a comment matched?)');
  assert.ok(files.size >= 100, `${files.size} modules`);
});

test('preload: a JSDoc import() type or a commented import is never followed', () => {
  const src = [
    "import { a } from './a.js';",
    'import {',
    '  b,',
    "} from '../b.js';",
    "export { c } from './c.js';",
    "import './side.js';",
    "// import { x } from './nope1.js';",
    " * @param {ReturnType<import('./nope2.js').f>} d",
    "const later = () => import('./lazy.js');",
  ].join('\n');
  const got = namedFiles(src, `${BASE}js/m.js`).map((u) => new URL(u).pathname);
  assert.deepEqual(got, ['/v/b1/js/a.js', '/v/b1/b.js', '/v/b1/js/c.js', '/v/b1/js/side.js']);
  assert.deepEqual(namedFiles("@import url('./x.css');\n@import url(\"y/z.css\");", `${BASE}s.css`)
    .map((u) => new URL(u).pathname), ['/v/b1/x.css', '/v/b1/y/z.css']);
});

test('preload: the views’ stylesheets and every sheet they @import are reached; the limiter keeps its width',
  async () => {
    let running = 0;
    let most = 0;
    const slow = async (u) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      return diskFetch(u);
    };
    const got = await warmGraph(VIEW_CSS.map(([href]) => urlOf(href)), { fetch: slow,
      limit: limiter(WARM_CONCURRENCY) });
    assert.deepEqual(got.failed, []);
    const files = got.files.map((u) => rel(fileOf(u)));
    for (const f of ['styles-v6-keyboard.css', 'styles-v6-sidebar.css', 'js/views/edit/panels/setlist.css']) {
      assert.ok(files.includes(f), f);
    }
    assert.ok(most <= WARM_CONCURRENCY && most >= 2, `at most ${WARM_CONCURRENCY} at once (${most})`);
  });

test('view-css: every sheet exists and has the href and attribute its view’s loader uses', () => {
  const src = (f) => fs.readFileSync(path.join(APP, f), 'utf8');
  const constOf = (f, name) => new RegExp(`(?<![A-Z0-9_])${name} = '([^']+)'`).exec(src(f))[1].replace(/^\.\//, '');
  const byAttr = Object.fromEntries(VIEW_CSS.map(([href, attr]) => [attr, href]));
  assert.equal(byAttr['data-v6-css'], constOf('js/views/v6/perform.js', 'V6_CSS_HREF'));
  assert.equal(byAttr['data-v6-edit-css'], constOf('js/views/v6/edit/edit.js', 'V6_EDIT_CSS_HREF'));
  assert.equal(byAttr['data-v6-chart-css'], constOf('js/views/v6/chart/chart.js', 'V6_CHART_CSS_HREF'));
  assert.equal(byAttr['data-chart-css'], constOf('js/views/v6/chart/chart.js', 'CHART_CSS_HREF'));
  assert.match(src('js/views/v6/perform.js'), /link\[data-v6-css\]/);
  assert.match(src('js/views/v6/edit/edit.js'), /link\[data-v6-edit-css\]/);
  assert.match(src('js/views/v6/chart/chart.js'), /linkCss\(CHART_CSS_HREF, 'data-chart-css'\)/);
  for (const [href] of VIEW_CSS) assert.ok(fs.existsSync(path.join(APP, href)), href);
  // index.html links styles.css itself, under the same attribute (views.js finds it and adds nothing)
  assert.match(src('remote/full/index.html'), /href="\/v\/%RIG_BUILD%\/styles\.css" data-rf-base-css/);
});

test('theme: root url()s move under the build; every font and image a theme names exists', () => {
  assert.equal(rebaseCssUrls("a{src:url('/fonts/A.woff2')} b{background:url(/themes/x.png)} c{u:url(\"/q.svg\")}"
    + ' d{u:url(//cdn/x)} e{u:url(#o)} f{u:url(./rel.png)}', '/v/b1/'),
  "a{src:url('/v/b1/fonts/A.woff2')} b{background:url(/v/b1/themes/x.png)} c{u:url(\"/v/b1/q.svg\")}"
    + ' d{u:url(//cdn/x)} e{u:url(#o)} f{u:url(./rel.png)}');
  const sheets = [...new Set(THEMES.map((t) => t.css).filter(Boolean))];
  assert.ok(sheets.length >= 4);
  for (const css of sheets) {
    const text = rebaseCssUrls(fs.readFileSync(path.join(APP, css), 'utf8'), '/v/b1/');
    assert.doesNotMatch(text, /url\(\s*['"]?\/(?!v\/b1\/)/, `${css}: a root url left`);
    for (const u of cssUrls(text, BASE)) {
      const f = fileOf(u);
      assert.ok(fs.existsSync(f), `${css} names ${rel(f)}`);
      assert.match(rel(f), /^(fonts|themes)\//, 'served by the static route (fonts/, themes/)');
    }
  }
});

test('layout: modules, phone tabs and the friendly / Mac-only lists are well formed', async () => {
  const { MODULES, FRIENDLY_HIDDEN, MAC_ONLY_HIDDEN, PHONE_HIDDEN, layoutFor } = await import(
    pathToFileURL(path.join(APP, 'remote/full/layout.js')).href);
  const ids = MODULES.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(MODULES.filter((m) => m.tab).map((m) => m.id), ['play', 'setlist', 'chart', 'edit', 'plugins']);
  for (const m of MODULES) {
    const places = ['view', 'side', 'bank', 'panel'].filter((k) => m[k]);
    assert.equal(places.length, 1, `${m.id}: one place`);
  }
  assert.ok(MODULES.find((m) => m.id === 'edit').trusted && MODULES.find((m) => m.id === 'bank').trusted);
  for (const sel of [...FRIENDLY_HIDDEN, ...MAC_ONLY_HIDDEN, ...PHONE_HIDDEN]) {
    assert.doesNotMatch(sel, /[{};]/, `${sel}: a selector, nothing else`);
  }
  assert.deepEqual([layoutFor(390), layoutFor(699), layoutFor(700), layoutFor(1099), layoutFor(1100)],
    ['phone', 'phone', 'tablet', 'tablet', 'laptop']);
});

// ---- remote-store changes (steps 6–7)
const quiet = { requestIdle: null, warn: () => {}, autoFlush: false, debounceMs: 0 };
const tick = () => new Promise((r) => setImmediate(r));
function remote(tier) {
  const clock = fakeClock();
  const sent = [];
  let t = tier;
  const store = createRemoteStore({ request: (msg) => new Promise((resolve) => sent.push({ msg, resolve })),
    tier: () => t, localStorage: fakeStorage(), timers: clock.timers, now: clock.now });
  store.setTier(t);
  return { store, clock, sent, setTier: (x) => {
    t = x;
    store.setTier(x);
  } };
}

test('Lock overlay (steps 6–7): control views see Lock (read-only look), trusted none, offline the Mac’s', () => {
  const mac = createStore({ storage: memoryStorage(), ...quiet });
  const snap = { t: 'snap', seq: 3, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) };
  const r = remote(null);
  r.store.applySnap(snap);
  assert.equal(r.store.get().settings.performLock, false, 'offline: the Mac’s (unlocked)');
  const seen = [];
  r.store.subscribe((st) => seen.push(st.settings.performLock));
  r.setTier('control');
  assert.equal(r.store.get().settings.performLock, true, 'control: the views’ Lock look');
  assert.equal(r.store.rawLocked(), false, 'the header keeps the Mac’s real Lock');
  assert.deepEqual(seen, [true], 'the views were told');
  r.setTier('trusted');
  assert.equal(r.store.get().settings.performLock, false);
  assert.deepEqual(seen, [true, false]);
});

test('a value the store keeps as absent (a slot’s muted:false) goes to the Mac as given; pending() until sent',
  async () => {
    const mac = createStore({ storage: memoryStorage(), ...quiet });
    const id = mac.get().settings.currentSongId;
    const r = remote('trusted');
    r.store.applySnap({ t: 'snap', seq: 1, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
    const p = `songs.${id}.patch.slots.0.muted`;
    assert.equal(r.store.set(p, true), true);
    assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'set', path: p, value: true });
    r.sent.at(-1).resolve({ t: 'ack', ok: true });
    await tick();
    assert.equal(r.store.set(p, false), true);
    assert.equal(r.store.pending(p), true, 'coalesced (sliders ≤ 20/s)');
    r.clock.advance(60);
    assert.equal(r.store.pending(p), false);
    const msg = r.sent.at(-1).msg;
    assert.equal(msg.path, p);
    assert.ok('value' in msg && msg.value === false, `sent ${JSON.stringify(msg)}`);
    // the Mac's store takes it the same way the mirror did
    mac.set(p, true);
    mac.set(p, msg.value);
    assert.equal(!!mac.getSong(id).patch.slots[0].muted, !!r.store.getSong(id).patch.slots[0].muted);
  });

test('Control: a write named by controlWrite (the Drone tile’s drone.mode) is sent as that command, the rest refused',
  () => {
    const mac = createStore({ storage: memoryStorage(), ...quiet });
    const id = mac.get().settings.currentSongId;
    const calls = [];
    const refused = [];
    const store = createRemoteStore({ request: () => new Promise(() => {}), tier: () => 'control',
      onRefuse: (e) => refused.push(e), localStorage: fakeStorage(), timers: fakeClock().timers,
      controlWrite: (path, value) => (path.endsWith('.drone.mode') ? (calls.push(value), true) : false) });
    store.setTier('control');
    store.applySnap({ t: 'snap', seq: 1, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
    assert.equal(store.set(`songs.${id}.drone.mode`, 'off'), true);
    assert.deepEqual(calls, ['off']);
    assert.equal(store.getSong(id).drone.mode, mac.getSong(id).drone.mode, 'nothing written here: the Mac decides');
    assert.equal(store.set(`songs.${id}.tempo`, 99), false);
    assert.deepEqual(refused, ['not-trusted']);
  });

test('views.js spyOn: reads of missing members are recorded, functions keep their this', async () => {
  // views.js imports the v6 views (DOM at use, not at import): only its spyOn is exercised here
  const { spyOn } = await import(pathToFileURL(path.join(APP, 'remote/full/views.js')).href);
  const seen = new Set();
  const t = new EventTarget();
  t.here = () => 1;
  const p = spyOn(t, 'controller', seen);
  let got = 0;
  p.addEventListener('x', () => (got += 1));
  t.dispatchEvent(new Event('x'));
  assert.equal(got, 1, 'EventTarget methods work through the proxy');
  assert.equal(p.here(), 1);
  assert.equal(typeof p.resumeAudio, 'undefined');
  assert.deepEqual([...seen], ['controller.resumeAudio']);
});

// ---- views review fixes (remote-views-skeptic)
test('B1: a null tier (reconnecting) keeps the overlay the views had; the Mac locked meanwhile shows them no Lock',
  () => {
    const mac = createStore({ storage: memoryStorage(), ...quiet });
    const r = remote('trusted');
    r.store.applySnap({ t: 'snap', seq: 1, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
    const seen = [];
    r.store.subscribe((st) => seen.push(st.settings.performLock));
    r.setTier(null);
    assert.deepEqual(seen, [], 'unknown: nothing changed for the views');
    r.store.applyPatch({ t: 'patch', seq: 2, set: [['settings.performLock', true]], del: [] });
    assert.equal(r.store.get().settings.performLock, false, 'trusted look kept while reconnecting');
    assert.equal(r.store.rawLocked(), true);
    assert.equal(r.store.knownTier, 'trusted');
    r.setTier('control');
    assert.equal(r.store.get().settings.performLock, true);
  });

test('S2: a write refused here tells every view, so a control that moved itself draws the store’s value again', () => {
  const mac = createStore({ storage: memoryStorage(), ...quiet });
  const id = mac.get().settings.currentSongId;
  const r = remote('control');
  r.store.applySnap({ t: 'snap', seq: 1, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
  const seen = [];
  r.store.subscribe((st, paths) => seen.push(paths));
  assert.equal(r.store.set(`songs.${id}.patch.slots.0.gain`, 0.2), false);
  assert.deepEqual(seen, [[`songs.${id}.patch.slots.0.gain`]]);
  r.setTier(null);
  assert.equal(r.store.set(`songs.${id}.tempo`, 99), false, 'offline');
  assert.deepEqual(seen.at(-1), [`songs.${id}.tempo`]);
});

test('S7: helpers go one at a time; a set waits behind one; rate-limited is waited out; a batch reports progress',
  async () => {
    const mac = createStore({ storage: memoryStorage(), ...quiet });
    const clock = fakeClock();
    const sent = [];
    const progress = [];
    const store = createRemoteStore({ request: (msg) => new Promise((resolve) => sent.push({ msg, resolve })),
      tier: () => 'trusted', localStorage: fakeStorage(), timers: clock.timers, now: clock.now,
      onProgress: (p) => progress.push(p) });
    store.setTier('trusted');
    store.applySnap({ t: 'snap', seq: 1, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push(store.addSong(null, { name: `Song ${i}`, setlistId: null }));
    store.set(`songs.${ids[3]}.notes`, 'n');
    clock.advance(TEXT_MS + 1);
    assert.equal(sent.length, 1, 'one helper on its way, the rest and the set wait');
    assert.equal(store.queued(), 5);
    const ack = async (a) => {
      sent.at(-1).resolve({ t: 'ack', ...a });
      await tick();
    };
    await ack({ ok: false, error: 'rate-limited' });
    assert.equal(sent.length, 1, 'waited, not refused');
    clock.advance(RETRY_MS);
    await tick();
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].msg, sent[0].msg, 'the same op again (its ids too)');
    for (let i = 0; i < 4; i++) await ack({ ok: true });
    assert.equal(sent.at(-1).msg.op, 'set', 'the set went last, after the song it names');
    await ack({ ok: true });
    assert.equal(store.queued(), 0);
    assert.deepEqual(progress.map((p) => [p.done, p.total, p.finished]), [[1, 4, false], [2, 4, false], [3, 4, false],
      [4, 4, false], [4, 4, true]]);
    assert.equal(Object.keys(store.get().songs).length, Object.keys(mac.get().songs).length + 4);
  });

test('S6 / B2 / S1: layout by the shorter side; keys never taken from a control; only shown modals count', async () => {
  const { layoutFor, keyForControl } = await import(pathToFileURL(path.join(APP, 'remote/full/layout.js')).href);
  assert.equal(layoutFor(844, 390), 'phone', 'a phone in landscape');
  assert.equal(layoutFor(932, 430, true), 'phone');
  assert.equal(layoutFor(1180, 820, true), 'laptop', 'an iPad in landscape');
  assert.equal(layoutFor(820, 1180, true), 'tablet');
  assert.equal(layoutFor(1440, 900), 'laptop');
  const ev = (tagName, attrs = {}) => ({ target: { tagName, getAttribute: (k) => attrs[k] ?? null,
    isContentEditable: false } });
  for (const t of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']) assert.equal(keyForControl(ev(t)), true, t);
  assert.equal(keyForControl(ev('DIV', { role: 'slider' })), true);
  assert.equal(keyForControl(ev('DIV')), false);
  assert.equal(keyForControl(ev('BODY')), false);
  const src = fs.readFileSync(path.join(APP, 'remote/full/layout.js'), 'utf8');
  assert.match(src, /!el\.closest\('\[hidden\]'\) && el\.getClientRects\(\)\.length > 0/, 'main.js escModalOpen test');
});

test('songListImport (Ryan 2026-11-29, S7): a ctx with songListImport false refuses a CSV song list in the chart '
  + 'review; a chart still saves; without the member the Mac’s path is unchanged', async () => {
  const { El } = await import('./mini-dom.mjs');
  const was = { document: globalThis.document, Node: globalThis.Node };
  globalThis.Node = El;
  globalThis.document = { createElement: (t) => new El(t), createTextNode: (s) => {
    const e = new El('#text');
    e.textContent = String(s);
    return e;
  } };
  try {
    const { chartReview } = await import(pathToFileURL(path.join(APP, 'js/views/chart/import.js')).href);
    const mac = createStore({ storage: memoryStorage(), ...quiet });
    const id = mac.get().settings.currentSongId;
    const csv = 'Title,Author\nOne,A\nTwo,B\n';
    const remoteRv = chartReview({ store: mac, songListImport: false }, id);
    const r1 = remoteRv.update(csv, { fileName: 'list.csv' });
    assert.equal(r1.canSave, false);
    assert.match(remoteRv.review.textContent, /add song lists at the Mac/);
    const n = Object.keys(mac.get().songs).length;
    assert.equal(remoteRv.save(csv).done, false);
    assert.equal(Object.keys(mac.get().songs).length, n, 'nothing added');
    assert.equal(remoteRv.update('{title: X}\n[G]la', { fileName: 'x.cho' }).canSave, true, 'a chart still saves');
    const macRv = chartReview({ store: mac }, id);
    const r2 = macRv.update(csv, { fileName: 'list.csv' });
    assert.equal(r2.canSave, true, 'the Mac: unchanged');
  } finally {
    globalThis.document = was.document;
    globalThis.Node = was.Node;
  }
});
