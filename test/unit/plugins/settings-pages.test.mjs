// SETTINGS2 (2.2): the pure parts of Settings › Plugins' list and pages (views/settings-plugins.js: the summary, the
// PANELS sidebar-tab seam over the sidebar's layout) and Settings › Mac › Phone remote's line
// (views/settings-remote.js remoteSummary). The pages themselves are tested in the settings suite
// (test/phase2/settings/plugins.mjs) and the native-shell suite (Mac › Phone remote).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sidebarTabOf, pluginsSummary, panelModuleOf } from '../../../app/js/views/settings-plugins.js';
import { remoteSummary } from '../../../app/js/views/settings-remote.js';
import { normalizePrefs, prefsWithShown } from '../../../app/js/views/v6/sidebar/sidebar.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('pluginsSummary: installed, running (or paused), and how many wait for settings', () => {
  assert.equal(pluginsSummary({ plugins: [] }), 'none installed');
  assert.equal(pluginsSummary(null), 'none installed');
  const list = [
    { id: 'a', state: 'running', enabled: true },
    { id: 'b', state: 'stopped', enabled: true, missing: ['Token'] },
    { id: 'c', state: 'stopped', enabled: false, missing: ['Token'] }, // off: not counted as waiting
  ];
  assert.equal(pluginsSummary({ plugins: list }), '3 installed · 1 running · 1 needs settings');
  assert.equal(pluginsSummary({ plugins: list, paused: true }), '3 installed · paused · 1 needs settings');
  list[2].enabled = true;
  assert.equal(pluginsSummary({ plugins: list }), '3 installed · 1 running · 2 need settings');
});

test('sidebarTabOf: has / shown / set over the sidebar layout (the ⋯ customize list\'s own prefs)', () => {
  const mid = panelModuleOf('com.example.ambient');
  assert.equal(mid, 'plugin:com.example.ambient', 'the PANELS module id (shared/plugin-panel.js panelModuleId)');
  let prefs = { open: true, order: ['setlist', 'drone', mid], hidden: ['drone'] };
  const commits = [];
  const layout = { mods: [{ id: 'setlist' }, { id: 'drone' }, { id: mid }], prefs: () => prefs,
    commit: (next) => {
      commits.push(next);
      prefs = next;
    } };
  const t = sidebarTabOf(layout, prefsWithShown);
  assert.equal(t.has(mid), true);
  assert.equal(t.has('plugin:other.id'), false);
  assert.equal(t.shown(mid), true);
  t.set(mid, false);
  assert.deepEqual(prefs, { open: true, order: ['setlist', 'drone', mid], hidden: ['drone', mid] },
    'only `hidden` changes; the rest of the prefs are kept');
  assert.equal(t.shown(mid), false);
  t.set(mid, false);
  assert.deepEqual(prefs.hidden, ['drone', mid], 'no duplicate');
  t.set(mid, true);
  assert.deepEqual(prefs.hidden, ['drone']);
  assert.equal(commits.length, 3);
  // prefs without `hidden` (an old layout) read as all shown
  prefs = { open: true, order: [] };
  assert.equal(t.shown(mid), true);
});

test('sidebarTabOf on the real normalizePrefs: the sidebar\'s own modules hide and show the same way', () => {
  const ids = ['setlist', 'drone', 'notes'];
  let prefs = normalizePrefs({}, ids);
  const t = sidebarTabOf({ mods: ids.map((id) => ({ id })), prefs: () => prefs,
    commit: (next) => { prefs = normalizePrefs(next, ids); } }, prefsWithShown);
  t.set('notes', false);
  assert.equal(t.shown('notes'), false);
  assert.ok(prefs.order.includes('notes'), 'its place is kept');
  t.set('notes', true);
  assert.equal(t.shown('notes'), true);
  // the customize list's rules: hiding the open tab opens another, and the last shown tab stays
  prefs = { ...prefs, tab: 'notes' };
  t.set('notes', false);
  assert.equal(prefs.tab, 'setlist');
  t.set('drone', false);
  t.set('setlist', false);
  assert.equal(t.shown('setlist'), true, 'the last tab is not hidden');
});

test('remoteSummary: Settings › Mac\'s one line for Phone remote', () => {
  assert.equal(remoteSummary(null), 'Off');
  assert.equal(remoteSummary({ on: false, paired: 3 }), 'Off');
  assert.equal(remoteSummary({ on: true }), 'On · 0 phones paired');
  assert.equal(remoteSummary({ on: true, paired: 1 }), 'On · 1 phone paired');
  assert.equal(remoteSummary({ on: true, paired: 2, fullRemote: true,
    requests: [{ device: 'd1', check: 47 }, { device: 'bad' }] }),
  'On · 2 phones paired · Full remote · 1 asking for access');
});

test('one list of permission words: the page and the sheet both draw shared/plugin-sheet.js permissionLines', () => {
  const view = read('app/js/views/settings-plugins.js');
  // the words live in plugin-sheet.js only (PCO's `setlist` and PANELS' `panel` lines are added there)
  for (const words of ['Play notes on your instruments', 'Show short messages in Rig', 'Add a tab to Perform',
    'Build setlists from your library', 'Control Rig:']) {
    assert.ok(!view.includes(words), `not copied into the view: ${words}`);
  }
  assert.equal((view.match(/permissionLines\(/g) || []).length, 2,
    'permissionList (the page and the sheet) and the sheet count');
});
