// PANELS (Rig 2.2, PANEL.md): the page's copy of the panel rules (app/js/shared/plugin-panel.js) against the vectors
// the Swift host runs too (native/apple/tests/plugins/panel-vectors.json, tests/plugins/panel.swift), the sheet line
// for the `panel` permission, and the sidebar layout's rules for plugin tabs (sidebar.js normalizePrefs: a plugin's
// place, shown / hidden, kept while it is away).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkPanelItems, updatePanelItem, acceptPanelInput, flatItems, cleanPanelTab, panelModuleId, panelPluginId,
  PANEL_MODULE_RE,
} from '../../../app/js/shared/plugin-panel.js';
import { cardWords, cleanCards, openingView, sliderValue, stepOption } from '../../../app/js/shared/plugin-card.js';
import { permissionLines } from '../../../app/js/shared/plugin-sheet.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const V = JSON.parse(fs.readFileSync(path.join(root, 'native/apple/tests/plugins/panel-vectors.json'), 'utf8'));
const sub = (got, want) => Object.entries(want).every(([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v));

test('panel.set vectors: the same verdicts and cleaning as the Swift host', () => {
  assert.ok(V.cases.length >= 25);
  for (const c of V.cases) {
    const r = checkPanelItems(c.items);
    if (c.expect === 'ok') {
      assert.equal(r.ok, true, `${c.name}: ${r.message}`);
      (c.clean || []).forEach((want, i) => {
        const got = want.id ? flatItems(r.items).find((x) => x.id === want.id) : r.items[i];
        assert.ok(sub(got, want), `${c.name}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
      });
    } else {
      assert.equal(r.ok, false, `${c.name}: accepted`);
      assert.equal(r.code, c.expect.code, `${c.name}: ${r.code} ${r.message}`);
    }
  }
});

test('panel.update vectors: one item changed, the rest untouched; a refusal changes nothing', () => {
  const base = checkPanelItems(V.updateBase).items;
  for (const c of V.updates) {
    const before = JSON.stringify(base);
    const r = updatePanelItem(base, c.id, c.props);
    assert.equal(JSON.stringify(base), before, `${c.name}: the input list is never changed`);
    if (c.expect === 'ok') {
      assert.equal(r.ok, true, `${c.name}: ${r.message}`);
      assert.ok(sub(r.item, c.clean), `${c.name}: ${JSON.stringify(r.item)}`);
      assert.ok(sub(flatItems(r.items).find((x) => x.id === c.id), c.clean), `${c.name}: in the list`);
    } else {
      assert.equal(r.ok, false, `${c.name}: accepted`);
      assert.equal(r.code, c.expect.code);
    }
  }
});

test('input vectors: what each item takes, and the value drawn at once', () => {
  const base = checkPanelItems(V.updateBase).items;
  for (const c of V.inputs) {
    const r = acceptPanelInput(base, c.id, c.value);
    if (c.expect) {
      assert.deepEqual(r && r.data, c.expect, c.name);
      if ('value' in c.expect) assert.equal(flatItems(r.items).find((x) => x.id === c.id).value, c.expect.value);
    } else assert.equal(r, null, c.name);
  }
  const off = checkPanelItems([{ type: 'button', id: 'b', label: 'B', disabled: true }]).items;
  assert.equal(acceptPanelInput(off, 'b'), null, 'a disabled item takes nothing');
  // REAL22: a slider gives the step it stands on, not the arithmetic behind it
  const s = checkPanelItems([{ type: 'slider', id: 's', label: 'S', min: 0.25, max: 2, step: 0.05, value: 1 }]).items;
  const r = acceptPanelInput(s, 's', 0.25 + 24 * 0.05); // 1.4500000000000002
  assert.deepEqual([r.data.value, r.items[0].value], [1.45, 1.45]);
});

test('PLUGCARD: the popover cleans what the Mac sends, orders a card and steps a choice', () => {
  const choice = { type: 'choice', id: 'm', label: 'Mood', value: 'b', options: ['a', 'b', 'c'].map((v) => ({ value: v, label: v })) };
  const slider = { type: 'slider', id: 'l', label: 'L', min: 0, max: 1.5, step: 0.05, value: 1 };
  const entry = { id: 'org.example.a', title: 'Amb\u202eient', name: 'Ambient', state: 'running', play: 'playing',
    items: [{ type: 'status', id: 's', text: '<b>x</b>\u0007' }, { type: 'button', id: 'b', label: 'Stop' }, choice, slider] };
  const m = cleanCards({ open: 2, ack: 5, list: [entry, entry, { ...entry, id: 'Bad Id' },
    { ...entry, id: 'org.example.b', play: 'loud', items: [{ type: 'video' }] }] });
  assert.deepEqual([m.open, m.ack, m.list.length], [2, 5, 2], 'no doubles, no bad ids');
  assert.equal(m.list[0].title, 'Ambient');
  assert.deepEqual(m.list[0].items.map((x) => x.id), ['m', 's', 'b', 'l'], 'choice, words, button, slider');
  assert.equal(m.list[0].items[1].text, '<b>x</b>', 'plain text, cleaned');
  assert.deepEqual([m.list[1].play, m.list[1].items], ['stopped', []], 'a bad item: no items');
  assert.equal(cleanCards({ list: 'x' }), null);
  assert.equal(openingView(m.list), 'org.example.a');
  assert.equal(openingView([{ id: 'x', play: 'paused' }]), null, 'paused: the songs');
  assert.equal(cardWords({ ...m.list[1], play: 'paused' }), 'Paused while you play');
  assert.deepEqual([1, -1, 2].map((by) => stepOption(choice, by).value), ['c', 'a', 'a'], 'round the end');
  assert.deepEqual([1, -1].map((by) => stepOption({ ...choice, value: null }, by).value), ['a', 'c']);
  assert.deepEqual([0.311, 1, -1].map((p) => sliderValue(slider, p)), [0.45, 1.5, 0], 'on its steps');
});

test('tab entries from the Mac are cleaned; module ids map both ways', () => {
  assert.deepEqual(cleanPanelTab({ id: 'org.example.ambient', title: 'Ambient‮', name: 'Ambient Pads',
    state: 'running', canStart: false, why: '' }), { id: 'org.example.ambient', title: 'Ambient',
    name: 'Ambient Pads', state: 'running', canStart: false, why: '', window: '' });
  // WINDOW (API 1.2): its window's title, cleaned and cut like the rest
  assert.equal(cleanPanelTab({ id: 'org.example.w', title: 'W', window: 'Li\u202eghts' }).window, 'Lights');
  assert.equal(cleanPanelTab({ id: 'org.example.w', title: 'W', window: { evil: 1 } }).window, '');
  assert.equal(cleanPanelTab({ id: 'Bad Id', title: 'x' }), null);
  assert.equal(cleanPanelTab({ id: 'org.example.x', title: '​' }), null, 'no title, no tab');
  assert.equal(cleanPanelTab({ id: 'org.example.x', title: 'Way too long a title' }).title.length, 12);
  assert.equal(cleanPanelTab({ id: 'org.example.x', title: 'X', state: 'weird' }).state, 'stopped');
  assert.equal(panelPluginId(panelModuleId('org.example.x')), 'org.example.x');
  assert.equal(panelPluginId('drone'), null);
  assert.ok(PANEL_MODULE_RE.test('plugin:org.example.x') && !PANEL_MODULE_RE.test('plugin:x'));
});

test('the permission sheet words `window` (API 1.2), after `panel`', () => {
  const lines = permissionLines({ window: true, panel: true, play: true }, 'integration');
  assert.deepEqual(lines.slice(-2).map((l) => [l.key, l.text]), [['panel', 'Add a tab to Perform’s sidebar'],
    ['window', 'Open its own window']]);
  assert.equal(permissionLines({ window: false }, 'integration').some((l) => l.key === 'window'), false);
});

test('the permission sheet words `panel`', () => {
  const lines = permissionLines({ panel: true, notify: true }, 'integration');
  assert.deepEqual(lines.find((l) => l.key === 'panel'), { key: 'panel', text: 'Add a tab to Perform’s sidebar' });
  assert.equal(permissionLines({}, 'integration').some((l) => l.key === 'panel'), false);
});
