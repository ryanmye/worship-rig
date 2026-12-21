// REAL22 (2.2): plugin-panels.js, the page's side of plugin tabs, against a fake __rigShell and sidebar (no DOM: the
// modules it adds are only looked at, never mounted).
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPluginPanels } from '../../../app/js/plugin-panels.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const tab = (id, state = 'running') => ({ id, title: 'Tab', name: 'A plugin', state, canStart: false, why: '' });
const ITEMS = [{ type: 'text', id: 'line', text: 'drawn' }];

/** The Mac: what `pluginPanels` answers now, and what the sidebar holds. */
function mac() {
  const m = { panels: [], items: {}, asked: 0, mods: [] };
  m.shell = { call: async (name) => {
    if (name !== 'pluginPanels') return null;
    m.asked += 1;
    return structuredClone({ panels: m.panels, items: m.items });
  } };
  const sidebar = { addModule: (x) => m.mods.push(x.id), removeModule: (id) => m.mods.splice(m.mods.indexOf(id), 1) };
  m.api = installPluginPanels({ rig: { shell: 'native', platform: 'macos' }, shell: m.shell, sidebar: () => sidebar,
    log: (t) => assert.fail(t) });
  return m;
}

test('a panel drawn before the list that names its tab is not lost', async () => {
  const m = mac();
  m.panels = [tab('org.example.a', 'stopped')];
  await tick();
  assert.deepEqual(m.mods, []); // asked at start, before anything was installed
  // plugin b: its first panel.set gets to the page before the (coalesced) list does
  m.panels = [tab('org.example.b')];
  m.items = { 'org.example.b': ITEMS };
  m.shell.pluginPanel('org.example.b', { op: 'set', items: ITEMS });
  m.shell.pluginPanels(m.panels);
  await tick();
  const [e] = m.api.entries();
  assert.equal(e.id, 'org.example.b');
  assert.deepEqual(e.items.map((i) => i.text), ['drawn']); // null before the fix: "Waiting for A plugin…" for good
  assert.deepEqual(m.mods, ['plugin:org.example.b']);
});

test('a panel for a plugin the Mac never lists asks once per message and draws nothing', async () => {
  const m = mac();
  await tick();
  const asked = m.asked;
  m.items = { 'org.example.gone': ITEMS };
  m.shell.pluginPanel('org.example.gone', { op: 'set', items: ITEMS });
  m.shell.pluginPanel('org.example.gone', { op: 'update', item: ITEMS[0] });
  await tick();
  assert.equal(m.asked, asked + 1);
  assert.deepEqual(m.api.entries(), []);
  assert.deepEqual(m.mods, []);
});
