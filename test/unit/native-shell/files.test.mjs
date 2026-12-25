// Lane N3 (B2): app/js/native-shell/30-files.js in a vm the way RigShellScripts injects it, over a fake rigShell.
// rig.saveText's call shape, and the window click listener that takes over every <a download> on a blob: / data:
// URL (its default prevented, so WKWebView never starts a navigation; the content saved through `saveFile`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadShell, fakeHandler, plain } from './fake-shell.mjs';

const SWIFT_FILES = path.join(ROOT, 'native/apple/Sources/Shared/RigFiles.swift');
const settle = () => new Promise((r) => setTimeout(r, 20));

/** A window with click listeners, fetch over a URL → Blob table, btoa. */
function filesWindow({ saveFile = () => ({ saved: true, name: 'x' }), blobs = {} } = {}) {
  const handler = fakeHandler({ saveFile });
  const listeners = [];
  const fetched = [];
  const s = loadShell({
    handler,
    pre: (w) => {
      w.addEventListener = (type, fn, capture) => listeners.push({ type, fn, capture });
      w.btoa = (x) => Buffer.from(x, 'latin1').toString('base64');
      w.fetch = (href) => {
        fetched.push(href);
        if (!(href in blobs)) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve({ blob: () => Promise.resolve(blobs[href]) });
      };
    },
  });
  /** Dispatches a click whose composed path is `nodes` (target first) to the capture listeners. */
  const click = (...nodes) => {
    const ev = {
      defaultPrevented: false, target: nodes[0],
      composedPath: () => nodes, preventDefault() { this.defaultPrevented = true; },
    };
    for (const l of listeners) if (l.type === 'click') l.fn(ev);
    return ev;
  };
  return { ...s, listeners, fetched, click };
}

/** A fake element. */
function el(tag, attrs = {}, href) {
  return {
    nodeType: 1, tagName: tag.toUpperCase(), href,
    hasAttribute: (n) => n in attrs, getAttribute: (n) => (n in attrs ? attrs[n] : null),
  };
}

test('SHARE: shareText hands the file and the button’s place to the share sheet; not on Windows', async () => {
  const { win, handler } = filesWindow();
  handler.postMessage = ((f) => (b) => (b.m === 'shareFile' ? (handler.calls.push(structuredClone(b)), Promise.resolve({ shared: true }))
    : f(b)))(handler.postMessage);
  assert.deepEqual(plain(await win.rig.shareText('Sunday.rigset', '{}', { x: 10, y: 20, width: 90, height: 44 })), { shared: true });
  assert.deepEqual(plain(handler.calls), [{ name: 'Sunday.rigset', text: '{}', x: 10, y: 20, width: 90, height: 44, m: 'shareFile' }]);
  const pc = loadShell({ config: { platform: 'windows' } }).win;
  assert.deepEqual([typeof pc.rig.shareText, typeof pc.rig.openedFile], ['undefined', 'undefined']);
  assert.equal(typeof win.rig.openedFile, 'function');
  const swift = fs.readFileSync(SWIFT_FILES, 'utf8') + fs.readFileSync(SWIFT_FILES.replace('RigFiles', 'RigLibrary'), 'utf8');
  for (const m of ['shareFile', 'openedFile']) assert.match(swift, new RegExp(`methods: \\[String\\] = \\[[^\\]]*"${m}"`));
  const yml = fs.readFileSync(path.join(ROOT, 'native/apple/project.yml'), 'utf8');
  assert.equal(yml.split('public.filename-extension: [rigset]').length - 1, 2, 'the Mac and the iPad open the file');
});

test('saveText: one saveFile call with the name and the text; the reply comes back as is', async () => {
  const saveFile = (b) => ({ saved: true, name: b.name, path: `/Users/r/${b.name}` });
  const { win, handler } = filesWindow({ saveFile });
  assert.equal(typeof win.rig.saveText, 'function');
  const r = await win.rig.saveText('Worship Rig library 2026-11-27.json', '{"schema":2}');
  assert.deepEqual(plain(r), { saved: true, name: 'Worship Rig library 2026-11-27.json',
    path: '/Users/r/Worship Rig library 2026-11-27.json' });
  await win.rig.saveText(null, 42);
  assert.deepEqual(plain(handler.calls), [
    { name: 'Worship Rig library 2026-11-27.json', text: '{"schema":2}', m: 'saveFile' },
    { name: '', text: '42', m: 'saveFile' },
  ]);
});

test('saveText: canceled and error replies pass through; no handler answers {error}', async () => {
  const c = filesWindow({ saveFile: () => ({ canceled: true }) });
  assert.deepEqual(plain(await c.win.rig.saveText('a.json', 'x')), { canceled: true });
  const e = filesWindow({ saveFile: () => ({ error: 'busy' }) });
  assert.deepEqual(plain(await e.win.rig.saveText('a.json', 'x')), { error: 'busy' });
  const none = loadShell({ handler: null, pre: (w) => { w.addEventListener = () => {}; } }).win;
  assert.deepEqual(plain(await none.rig.saveText('a.json', 'x')), { error: 'shell unavailable' });
});

test('capture listeners on window for click and auxclick; injected twice they are still one each', () => {
  const s = filesWindow();
  const clicks = () => s.listeners.filter((l) => /click$/.test(l.type)); // 35-app.js adds a 'load' one (lane N5)
  assert.deepEqual(clicks().map((l) => [l.type, l.capture]), [['click', true], ['auxclick', true]]);
  const save = s.win.rig.saveText;
  s.run();
  assert.equal(clicks().length, 2);
  assert.equal(s.win.rig.saveText, save);
});

test('a blob: <a download> click is taken over: default prevented, the JSON text saved under its name', async () => {
  const href = 'blob:rig://app/0b5e';
  const s = filesWindow({ blobs: { [href]: new Blob(['{"kind":"song","é":1}'], { type: 'application/json' }) } });
  const a = el('a', { download: 'Amazing Grace.rig-song.json', href }, href);
  const ev = s.click(a, el('body'));
  assert.equal(ev.defaultPrevented, true, 'WebKit must never see this click');
  await settle();
  assert.deepEqual(s.fetched, [href], 'read at once (before any revokeObjectURL)');
  assert.deepEqual(plain(s.handler.calls), [{ name: 'Amazing Grace.rig-song.json', text: '{"kind":"song","é":1}',
    m: 'saveFile' }]);
});

test('a click on a child of the anchor; a data: URL; text/* types go as text', async () => {
  const href = 'data:text/plain;charset=utf-8,hi%20there';
  const s = filesWindow({ blobs: { [href]: new Blob(['hi there'], { type: 'text/plain;charset=utf-8' }) } });
  const a = el('a', { download: 'notes.txt' }, href);
  const ev = s.click(el('span'), a, el('body'));
  assert.equal(ev.defaultPrevented, true);
  await settle();
  assert.deepEqual(plain(s.handler.calls), [{ name: 'notes.txt', text: 'hi there', m: 'saveFile' }]);
});

test('binary (a WAV, an untyped blob) goes as base64, byte for byte; an empty download attribute names it',
  async () => {
  const bytes = Uint8Array.from({ length: 70000 }, (_, i) => (i * 37) & 255);
  const s = filesWindow({ blobs: {
    'blob:rig://app/w': new Blob([bytes], { type: 'audio/wav' }),
    'blob:rig://app/u': new Blob([Uint8Array.of(0, 255, 1)]),
  } });
  s.click(el('a', { download: 'Rig 2026-11-27 1015.wav' }, 'blob:rig://app/w'));
  s.click(el('a', { download: '' }, 'blob:rig://app/u'));
  await settle();
  const [wav, untyped] = s.handler.calls;
  assert.equal(wav.name, 'Rig 2026-11-27 1015.wav');
  assert.equal(wav.text, undefined);
  assert.deepEqual(Buffer.from(wav.base64, 'base64'), Buffer.from(bytes));
  assert.deepEqual(plain(untyped), { name: 'download', base64: 'AP8B', m: 'saveFile' });
});

test('left alone: links without download, http(s) / rig:// downloads, clicks already prevented, non-anchors',
  async () => {
    const s = filesWindow({ blobs: { 'blob:rig://app/1': new Blob(['x'], { type: 'text/plain' }) } });
    const cases = [
      [el('a', {}, 'blob:rig://app/1')],
      [el('a', { download: 'x.json' }, 'https://example.com/x.json')],
      [el('a', { download: 'x.json' }, 'rig://app/docs/x.json')],
      [el('button', { download: 'x' })],
      [{ nodeType: 3 }, el('div')],
    ];
    for (const c of cases) assert.equal(s.click(...c).defaultPrevented, false, JSON.stringify(c[0].href || c[0]));
    const pre = { defaultPrevented: true, composedPath: () => [el('a', { download: 'x' }, 'blob:rig://app/1')],
      preventDefault() { throw new Error('not again'); } };
    s.listeners[0].fn(pre);
    await settle();
    assert.deepEqual(s.handler.calls, []);
    assert.deepEqual(s.fetched, []);
  });

test('a read that fails or a refused save warns (never console.error) and resolves {error}', async () => {
  const s = filesWindow({ saveFile: () => ({ error: 'disk full' }),
    blobs: { 'blob:rig://app/ok': new Blob(['x'], { type: 'text/plain' }) } });
  s.click(el('a', { download: 'gone.json' }, 'blob:rig://app/revoked'));
  s.click(el('a', { download: 'full.json' }, 'blob:rig://app/ok'));
  await settle();
  const texts = s.warns.map((w) => String(w[0]));
  assert.equal(texts.length, 2, texts.join(' | '));
  assert.ok(texts.some((t) => /could not read gone\.json/.test(t)), texts.join(' | '));
  assert.ok(texts.some((t) => /could not save full\.json: disk full/.test(t)), texts.join(' | '));
});

test('not the native shell: no saveText, no listener (Chrome / Electron keep their <a download>)', () => {
  const listeners = [];
  const theirs = { isElectron: true };
  const s = loadShell({ pre: (w) => { w.rig = theirs; w.addEventListener = (...a) => listeners.push(a); } });
  assert.equal(s.win.rig.saveText, undefined);
  assert.deepEqual(listeners, []);
});

test('Swift side: RigFiles answers saveFile, caps at the same size, and reads text or base64', () => {
  const swift = fs.readFileSync(SWIFT_FILES, 'utf8');
  assert.match(swift, /let methods: \[String\] = \["saveFile", "shareFile"\]/);
  assert.match(swift, /static let maxBytes = 64 \* 1024 \* 1024/);
  const js = fs.readFileSync(path.join(ROOT, 'app/js/native-shell/30-files.js'), 'utf8');
  assert.match(js, /var MAX_BYTES = 64 \* 1024 \* 1024;/);
  assert.ok(swift.includes('body["text"] as? String') && swift.includes('body["base64"] as? String'));
});

test('n3-skeptic: an SVG <a download> (href is an SVGAnimatedString) is taken over by its href attribute',
  async () => {
    const href = 'blob:rig://app/svg';
    const s = filesWindow({ blobs: { [href]: new Blob(['<svg/>'], { type: 'image/svg+xml' }) } });
    const a = el('a', { download: 'chart.svg', href }, { baseVal: href, animVal: href });
    assert.equal(s.click(a).defaultPrevented, true);
    await settle();
    assert.deepEqual(plain(s.handler.calls), [{ name: 'chart.svg', text: '<svg/>', m: 'saveFile' }]);
  });

test('n3-skeptic F1: afterSave toasts at once for a browser download, only on {saved} in the native app',
  async () => {
    const { afterSave } = await import('../../../app/js/views/edit/lib.js');
    const seen = [];
    afterSave(undefined, () => seen.push('browser'));
    assert.deepEqual(seen, ['browser'], 'synchronous, as before N3');
    afterSave(Promise.resolve({ saved: true, name: 'a.json' }), () => seen.push('saved'));
    afterSave(Promise.resolve({ canceled: true }), () => seen.push('canceled'));
    afterSave(Promise.resolve({ error: 'busy' }), () => seen.push('error'));
    await settle();
    assert.deepEqual(seen, ['browser', 'saved']);
  });

test('n3-skeptic O-mid: a middle-click (auxclick, button 1) is taken over; a right-click (button 2) is not',
  async () => {
    const href = 'blob:rig://app/mid';
    const s = filesWindow({ blobs: { [href]: new Blob(['m'], { type: 'text/plain' }) } });
    const aux = s.listeners.find((l) => l.type === 'auxclick').fn;
    const mk = (button) => ({ button, defaultPrevented: false,
      composedPath: () => [el('a', { download: 'm.txt' }, href)], preventDefault() { this.defaultPrevented = true; } });
    const right = mk(2);
    aux(right);
    assert.equal(right.defaultPrevented, false);
    const mid = mk(1);
    aux(mid);
    assert.equal(mid.defaultPrevented, true);
    await settle();
    assert.deepEqual(plain(s.handler.calls), [{ name: 'm.txt', text: 'm', m: 'saveFile' }]);
  });

test('n3-skeptic F4 / E2: a failed read hands the URL to an attached, marked <a download> (WebKit\'s WKDownload '
  + 'path); the listener lets that copy through (no loop) and it is removed after its click', async () => {
  const made = [];
  const href = 'blob:rig://app/unreadable';
  const s = filesWindow();
  const body = { kids: [], appendChild(a) { this.kids.push(a); a.parent = this; } };
  s.win.document = { body, createElement: (tag) => {
    const attrs = {};
    const a = {
      tag, clicked: 0, style: {}, parent: null, attrs, nodeType: 1, tagName: tag.toUpperCase(),
      setAttribute: (n, v) => { attrs[n] = v; },
      hasAttribute: (n) => n in attrs || (n === 'download' && !!a.download),
      getAttribute: (n) => (n === 'download' ? a.download : attrs[n] ?? null),
      remove() { body.kids = body.kids.filter((k) => k !== this); this.parent = null; },
      // the click reaches window's capture listener as a real attached click would
      click() {
        this.clicked += 1;
        this.attachedAtClick = !!this.parent;
        this.prevented = s.click(this).defaultPrevented;
      },
    };
    made.push(a);
    return a;
  } };
  const ev = s.click(el('a', { download: 'x.json' }, href));
  assert.equal(ev.defaultPrevented, true);
  await settle();
  assert.equal(made.length, 1, 'one copy, no loop');
  const a = made[0];
  assert.deepEqual([a.href, a.download, a.clicked, a.attachedAtClick, a.prevented, a.style.display],
    [href, 'x.json', 1, true, false, 'none']);
  assert.deepEqual(a.attrs, { 'data-rig-handoff': '' });
  assert.deepEqual(body.kids, [], 'removed after the click');
  assert.deepEqual(s.handler.calls, [], 'nothing reached saveFile');
  assert.deepEqual(s.fetched, [href], 'read once');
  assert.match(String(s.warns[0][0]), /could not read x\.json .*handing it to WebKit/);
});

test('E2: an <a download> marked data-rig-handoff is left to WebKit; an unmarked one is still taken over', () => {
  const s = filesWindow({ blobs: {} });
  const marked = s.click(el('a', { download: 'm.json', 'data-rig-handoff': '' }, 'blob:rig://app/m'));
  assert.equal(marked.defaultPrevented, false);
  assert.deepEqual(s.fetched, []);
  const plainA = s.click(el('a', { download: 'p.json' }, 'blob:rig://app/p'));
  assert.equal(plainA.defaultPrevented, true);
  assert.deepEqual(s.fetched, ['blob:rig://app/p']);
});
