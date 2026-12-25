// The Windows app's words (app/js/shared/platform.js): one flag, one list, and nothing changes anywhere else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWindows, os, shownPath } from '../../../app/js/shared/platform.js';
import { acceleratorError, formatAccelerator } from '../../../app/js/shared/hotkeys.js';
import { macSummary } from '../../../app/js/views/v6/settings-summary.js';

const JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../app/js');
const TEXTS = ['Fade everything out over 6 s (⌘⇧F).', 'Selected: press ⌘C (Ctrl+C) to copy it.', 'Record to WAV (⌘R)',
  'more sound than this Mac’s memory', 'This Mac', 'Mac app', '⌘. (Ctrl+.) always panics.', 'Mac',
  'unlock, then Settings › Mac › Remote.', 'also while the Mac is locked. The Mac app', ' · Mac: charts only',
  'can’t reach it (the Mac is on more than one network):'];

test('on Windows: Ctrl, this PC, the Windows app', () => {
  const win = { platform: 'windows' };
  assert.deepEqual(TEXTS.map((t) => os(t, win)), ['Fade everything out over 6 s (Ctrl+Shift+F).',
    'Selected: press Ctrl+C to copy it.', 'Record to WAV (Ctrl+R)', 'more sound than this PC’s memory', 'This PC',
    'Windows app', 'Ctrl+. always panics.', 'PC', 'unlock, then Settings › PC › Remote.',
    'also while the PC is locked. The Windows app', ' · PC: charts only', 'can’t reach it (the PC is on more than one network):']);
  assert.equal(os(null, win), null);
});

test('paths: Windows’ slashes on Windows, untouched elsewhere', () => {
  assert.equal(shownPath('C:/Users/José/Music/a.wav', { platform: 'windows' }), 'C:\\Users\\José\\Music\\a.wav');
  assert.equal(shownPath('/Users/me/b.wav', { platform: 'macos' }), '/Users/me/b.wav');
  assert.equal(shownPath(null, { platform: 'windows' }), null);
});

test('shortcuts in Windows’ words, and only there', () => {
  const keys = (acc) => formatAccelerator(acc, { mac: false });
  assert.equal(keys('Control+Alt+Command+]'), 'Ctrl+Alt+Super+]');
  assert.equal(acceleratorError('Control+Alt+Delete'), null);
  globalThis.rig = { platform: 'windows' };
  try {
    assert.equal(keys('Control+Alt+Command+]'), 'Ctrl+Alt+Win+]');
    assert.match(acceleratorError('Control+C'), /two of Ctrl, Alt and Win/);
    assert.match(acceleratorError('Control+Alt+Delete'), /^Windows uses Ctrl\+Alt\+Delete/);
    assert.equal(acceleratorError('Control+Command+Q'), null, 'the Mac’s own shortcuts are free here');
  } finally {
    delete globalThis.rig;
  }
  assert.equal(macSummary({ menuBarMode: true }), 'menu bar on · updates on');
  assert.equal(macSummary({ menuBarMode: true, windows: true }), 'background on · updates on');
});

test('everywhere else a text is exactly itself', () => {
  for (const rig of [undefined, null, {}, { platform: 'macos' }, { platform: 'ipados' }, { platform: 'darwin' }]) {
    assert.equal(isWindows(rig), false);
    for (const t of TEXTS) assert.equal(os(t, rig), t);
  }
});

test('what os() gets is written in the page: no text of a song or a file goes through it', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
    ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
  let calls = 0;
  for (const f of walk(JS)) {
    if (f.endsWith('platform.js')) continue;
    const src = fs.readFileSync(f, 'utf8');
    if (!/shared\/platform\.js'/.test(src)) continue;
    for (const m of src.matchAll(/(?<![\w.])os\((.)/g)) {
      calls += 1;
      if (/os\(el\.title\)/.test(src.slice(m.index, m.index + 12))) continue; // main.js: index.html's own titles
      assert.equal(m[1], "'", `${f}: ${src.slice(m.index, m.index + 60)}`);
    }
  }
  assert.ok(calls >= 10);
});
