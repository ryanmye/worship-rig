// Lane PL8: the SetFlow plugin's pure parts (keys, titles, the protocol reader) and its package: the manifest against
// the app's copy of the schema and the host's own lists, the SDK copy, the files Rig would install. Lane SETFLOW11:
// SetFlow 1.1 (API 1.1, a panel, Rig 2.2.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseKey, keyDelta, normTitle, looseTitle, sectionKey } from '../../../plugins/setflow/lib/music.js';
import { readStatus, readSections, readInputs, parseMessage } from '../../../plugins/setflow/lib/setflow.js';
import { grantedPort } from '../../../plugins/setflow/lib/link.js';
import { TOPICS, KEEP_PLAYING_ON_DISCONNECT } from '../../../plugins/setflow/lib/plugin.js';
import { PLUGIN_ID, PLUGIN_VERSION, PLUGIN_API } from '../../../plugins/setflow/main.js';
import { PANEL_TITLE } from '../../../plugins/setflow/lib/panel.js';
import { PLUGIN_GRANTABLE } from '../../../app/js/shared/plugin-ops.js';
import { TOPICS as RIG_TOPICS } from '../../../app/js/shared/plugin-topics.js';
import { compile } from '../../../tools/plugins/schema-lite.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dir = path.join(root, 'plugins/setflow');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));

test('keys: SetFlow and Rig spellings, slash chords, minor, garbage', () => {
  const k = (s) => {
    const r = parseKey(s);
    return r && `${r.pc}${r.minor ? 'm' : ''}`;
  };
  assert.equal(k('C'), '0');
  assert.equal(k('Bb'), '10');
  assert.equal(k('A#'), '10');
  assert.equal(k('B♭'), '10');
  assert.equal(k('F#m'), '6m');
  assert.equal(k('C#m'), '1m');
  assert.equal(k('Ebm'), '3m');
  assert.equal(k('E minor'), '4m');
  assert.equal(k('Cmaj7'), '0');
  assert.equal(k('CM'), '0');
  assert.equal(k('G/B'), '7');
  assert.equal(k('Cb'), '11');
  assert.equal(k(' e '), '4');
  for (const bad of ['', 'H', 'X#', '7', null, 5, 'x'.repeat(65)]) assert.equal(parseKey(bad), null, String(bad));
  assert.equal(keyDelta(4, 5), 1);
  assert.equal(keyDelta(5, 2), -3);
  assert.equal(keyDelta(0, 6), 6);
  assert.equal(keyDelta(0, 7), -5);
  assert.equal(keyDelta(11, 0), 1);
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) {
    const d = keyDelta(a, b);
    assert.ok(d >= -5 && d <= 6 && ((a + d + 12) % 12) === b);
  }
});

test('titles and section keys', () => {
  assert.equal(normTitle('  Way-Maker! '), 'way maker');
  assert.equal(normTitle('Él Shaddai'), 'el shaddai');
  assert.equal(normTitle('Holy & Anointed'), 'holy and anointed');
  assert.equal(looseTitle('The Blessing (Live) [Key of B]'), 'blessing');
  assert.equal(sectionKey('Pre-Chorus'), 'prechorus');
  assert.equal(sectionKey('pre chorus'), 'prechorus');
  assert.equal(normTitle(null), '');
});

test('the protocol reader: a full status, a status with nothing playing, and broken shapes', () => {
  const st = {
    state: { sessionId: 's1', revision: 4, songId: 'g1', status: 'active', performanceKey: 'G', vamping: true,
      currentOccurrenceId: 'occ-2', sequence: [{ id: 'occ-1', sectionId: 'a' }, { id: 'occ-2', sectionId: 'b' },
        { bogus: true }, 'x'], somethingNew: 1 },
    controllerId: 'md', title: 'T', recovery: null,
    service: { setlistId: 'x', name: 'Sun', index: 1, items: [{ title: 'A', performanceKey: 'C' }, 7] },
  };
  const v = readStatus(st);
  assert.deepEqual(v.session, { id: 's1', revision: 4, songId: 'g1', status: 'active', key: 'G', vamping: true,
    occurrenceId: 'occ-2', sectionId: 'b', sequence: [{ id: 'occ-1', sectionId: 'a' }, { id: 'occ-2',
      sectionId: 'b' }] });
  assert.deepEqual(v.service, { name: 'Sun', index: 1, items: [{ title: 'A', key: 'C' }, { title: null,
    key: null }] });
  assert.equal(v.controllerId, 'md');
  assert.deepEqual(readStatus({ state: null, controllerId: null, title: null, service: null }),
    { session: null, controllerId: null, title: null, service: null });
  for (const bad of [null, 'x', [], { state: 5 }, { state: { sessionId: 3 } }]) assert.equal(readStatus(bad).session,
    null);
  // an occurrence id that isn't in the sequence reads as no section (never a wrong one)
  const ghost = readStatus({ state: { sessionId: 's', currentOccurrenceId: 'nope', sequence: [] } });
  assert.equal(ghost.session.sectionId, null);
  assert.equal(ghost.session.status, 'unknown');
  assert.deepEqual([...readSections({ sections: [{ id: 'a', type: 'verse', sourceLabel: 'Verse 1' }, { id: 3 },
    { id: 'b' }] })], [['a', { type: 'verse', label: 'Verse 1' }], ['b', { type: '', label: '' }]]);
  assert.equal(readSections('x').size, 0);
  assert.deepEqual(readInputs({ approved: [{ clientId: 'a' }, null], pending: 'x' }),
    { approved: new Set(['a']), pending: new Set() });
  assert.equal(parseMessage('{"type":1}'), null);
  assert.equal(parseMessage('[]'), null);
  assert.deepEqual(parseMessage('{"type":"x","y":1}'), { type: 'x', y: 1 });
});

test('the port comes from the manifest\'s net grant', () => {
  assert.equal(grantedPort(manifest.permissions, 'ws'), 5280);
  assert.equal(grantedPort({ net: [{ proto: 'ws', host: '$setting:host', port: 6000 }] }, 'ws'), 6000);
  assert.equal(grantedPort({}, 'http'), 5280);
});

test('manifest: valid against the app\'s schema, and matches the code', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'native/docs/plugin-api/manifest.schema.json'), 'utf8'));
  // until the app's schema has API 1.1's panel (the PANELS lane), the panel block and permission are checked below
  // by PANEL.md's rules and the rest by the schema; once it has, the whole manifest
  const { panel, ...rest } = manifest;
  const { panel: panelPermission, ...permissions } = manifest.permissions;
  const r = compile(schema)(schema.properties.panel ? manifest : { ...rest, permissions });
  assert.ok(r.valid, JSON.stringify(r.errors));
  assert.equal(manifest.id, PLUGIN_ID);
  assert.equal(manifest.version, PLUGIN_VERSION);
  assert.equal(manifest.version, '1.1.0');
  assert.equal(manifest.api, PLUGIN_API);
  // PANEL.md: a panel needs api 1.1, Rig 2.2.0, the literal `true` permission, and a block with a title of 1–12
  assert.equal(manifest.api, '1.1');
  assert.equal(manifest.minRig, '2.2.0');
  assert.equal(panelPermission, true);
  assert.deepEqual(panel, { title: PANEL_TITLE });
  assert.equal(manifest.integration.keepPlayingOnDisconnect, KEEP_PLAYING_ON_DISCONNECT);
  assert.deepEqual([...TOPICS].sort(), [...manifest.permissions.read].sort());
  assert.ok(manifest.permissions.read.every((t) => RIG_TOPICS.includes(t)));
  // only actions the host already allows integrations (the allowlist is not widened, PL8 brief)
  for (const a of manifest.permissions.actions) assert.ok(PLUGIN_GRANTABLE.includes(a), a);
  assert.ok(!manifest.permissions.actions.includes('panic'), 'the end is a fade, never PANIC (D39)');
  assert.equal(manifest.license, 'PolyForm-Noncommercial-1.0.0');
  // every action the code sends is in the manifest
  const code = fs.readFileSync(path.join(dir, 'lib/follower.js'), 'utf8');
  const used = [...code.matchAll(/(\w+): '([a-zA-Z.]+)'/g)].filter(([, k]) => ['scene', 'fade', 'swell', 'song',
    'key', 'cue'].includes(k)).map(([, , v]) => v);
  assert.deepEqual([...new Set(used)].sort(), [...manifest.permissions.actions].sort());
});

test('package: only shippable files; the SDK is an exact copy; licences', () => {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(path.relative(dir, p));
    }
  };
  walk(dir);
  assert.deepEqual(files.sort(), ['LICENSE', 'lib/conductor.js', 'lib/follower.js', 'lib/link.js', 'lib/music.js',
    'lib/panel.js', 'lib/plugin.js', 'lib/setflow.js', 'main.js', 'manifest.json', 'rig-plugin.js']);
  // api.md §3 path rule (no dot files, segments of letters, digits, _ - . space)
  for (const f of files) assert.match(f, /^([A-Za-z0-9_][A-Za-z0-9_ .-]*\/)*[A-Za-z0-9_][A-Za-z0-9_ .-]*$/);
  const sdk = fs.readFileSync(path.join(dir, 'rig-plugin.js'));
  assert.match(sdk.toString('utf8', 0, 80), /^\/\/ SPDX-License-Identifier: MIT\n\/\/ Copyright \(c\) 2026 Ryan Ye/);
  // the copy of the plugin SDK's sdk/js/rig-plugin.js at a008b78 (API 1.1 panel and setSettings), byte for byte, as
  // SetFlow 1.1 bundles it (a re-copy changes this on purpose)
  assert.equal(crypto.createHash('sha256').update(sdk).digest('hex'),
    'cf18c2dad4840a5d41aca1874ba8be6bd0e7127f340a507675ebd0daae64f047');
  const beside = path.resolve(root, '../worship-rig-plugins/sdk/js/rig-plugin.js');
  // a checkout of the SDK beside this repo, at the same API version (one still at 1.0 is older than SetFlow 1.1's)
  const apiOf = (b) => (/export const API_VERSION = '([0-9.]+)'/.exec(b.toString('utf8')) || [])[1];
  if (fs.existsSync(beside) && apiOf(fs.readFileSync(beside)) === apiOf(sdk)) {
    assert.ok(fs.readFileSync(beside).equals(sdk), 'equal to the plugins repo\'s SDK');
  }
  for (const f of files.filter((x) => x.endsWith('.js') && x !== 'rig-plugin.js')) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.match(t, /^\/\/ SPDX-License-Identifier: PolyForm-Noncommercial-1\.0\.0\n/, f);
    for (const [i, line] of t.split('\n').entries()) assert.ok(line.length <= 120, `${f}:${i + 1} is over 120`);
  }
  // and the JSON beside it (review N2: the package test looked at .js only)
  for (const f of [path.join(dir, 'manifest.json'), path.join(dir, '../package.json')]) {
    const t = fs.readFileSync(f, 'utf8');
    for (const [i, line] of t.split('\n').entries()) assert.ok(line.length <= 120, `${f}:${i + 1} is over 120`);
  }
  assert.ok(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8').includes('PolyForm Noncommercial License 1.0.0'));
  const lic = fs.readFileSync(path.join(root, 'LICENSES.md'), 'utf8');
  assert.match(lic, /plugins\/setflow\/rig-plugin\.js/, 'LICENSES.md has the SDK copy\'s row');
});
