// PACKS (D100): Settings › Sounds & Samples › More sounds: the rows and their words (js/shared/sound-packs.js), and that a
// sound pack is no plugin in Settings › Plugins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packRows, packState, packBarText, firstSize, isSoundPack } from '../../../app/js/shared/sound-packs.js';
import { pluginsSummary } from '../../../app/js/shared/plugin-summary.js';

const offer = (id, more = {}) => ({ id, name: 'Concert Grand', version: '1.0.0', description: 'A grand in ten layers.', size: 112503861,
  group: 'grand', label: 'Full', state: 'install', ...more });
const TWO = [offer('org.example.grand'), offer('org.example.grand-small', { label: 'Small', size: 55076243 })];
const mine = (id, soundPack = {}, more = {}) => ({ id, name: 'Concert Grand', kind: 'content', author: 'Someone', license: 'CC-BY-4.0', ...more,
  soundPack: { name: 'concert-grand', state: 'ready', why: null, bytes: 112415000, size: 112503861, ...soundPack } });

test('two sizes are one row; what is installed but no longer offered can still be removed', () => {
  const [row, ...more] = packRows(TWO, [mine('org.example.grand-small'), { id: 'x', kind: 'integration' }]);
  assert.deepEqual([more.length, row.name, row.text, row.sizes.map((s) => [s.label, !!s.plugin])],
    [0, 'Concert Grand', 'A grand in ten layers.', [['Full', false], ['Small', true]]]);
  assert.equal(firstSize(row).label, 'Small', 'the one that is here');
  assert.equal(firstSize(packRows(TWO, [])[0]).label, 'Full');
  const gone = packRows([], [mine('org.example.old'), mine('org.example.none', { state: 'missing' })]);
  assert.deepEqual(gone.map((r) => [r.group, packState(r.sizes[0]).kind]), [['org.example.old', 'installed']]);
  assert.deepEqual(packRows(undefined, undefined), []);
});

test('every state has its words and the button that helps', () => {
  const at = (soundPack, o = {}, p = {}) => packState({ ...packRows([offer('a.b', o)], soundPack ? [mine('a.b', soundPack, p)] : [])[0].sizes[0] });
  assert.deepEqual(at(null), { kind: 'get', text: '', get: 'Get', how: 'install' });
  assert.deepEqual(at({ state: 'missing' }).how, 'sounds', 'installed, its sounds never came or were deleted');
  assert.deepEqual(at({ state: 'missing' }, { state: 'update' }).how, 'install', 'the newer one at once');
  const no = at({ state: 'missing', why: 'there isn’t enough room on the disk' });
  assert.deepEqual([no.kind, no.text, no.get], ['failed', 'It didn’t come: there isn’t enough room on the disk.', 'Try again']);
  assert.equal(at({ state: 'getting' }).kind, 'getting');
  assert.deepEqual(at({}), { kind: 'installed', text: 'Installed', remove: true });
  assert.equal(at({ state: 'old' }).get, 'Update');
  const own = at({ state: 'changed' });
  assert.deepEqual([own.replace, own.remove, own.get], [true, true, undefined]);
  const out = at({}, {}, { revoked: true });
  assert.deepEqual([out.kind, out.remove, out.get], ['withdrawn', true, undefined]);
  assert.equal(packState({ ...packRows(TWO, [])[0].sizes[0] }, true).kind, 'getting', 'pressed: its bar at once');
  assert.equal(packBarText(30e6, 112503861), 'Downloading: 30 MB of 113 MB');
  assert.equal(packBarText(1e6, 112503861, 'downloading', true), 'Downloading: 1 MB of at most 113 MB');
});

test('Settings › Plugins doesn’t count them', () => {
  assert.equal(isSoundPack(mine('a')), true);
  assert.equal(pluginsSummary({ plugins: [mine('a'), { id: 'b', kind: 'integration', state: 'running' }] }), '1 installed · 1 on');
});
