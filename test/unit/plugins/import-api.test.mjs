// Lane PL3: window.rig.plugins' importer members (app/js/plugin-host/rig-plugins.js, PL4's page API) post PL3's
// rigShell methods (RigPluginImports: pluginGrant* / pluginImport*) with their arguments cleaned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadShell, plain } from '../native-shell/fake-shell.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const API = fs.readFileSync(path.join(root, 'app/js/plugin-host/rig-plugins.js'), 'utf8');

test('rig.plugins: the importer members post pluginGrant* / pluginImport*', async () => {
  const calls = [];
  const answer = (b) => {
    calls.push(plain(b));
    return { ok: true };
  };
  const methods = ['pluginGrantList', 'pluginGrantPick', 'pluginGrantRevoke', 'pluginImportScan', 'pluginImportRun',
    'pluginImportCancel', 'pluginImportState'];
  const { win } = loadShell({ handlers: Object.fromEntries(methods.map((m) => [m, answer])) });
  vm.runInContext(API, win);
  const P = win.rig.plugins;
  await P.grants('a.b');
  await P.pickGrant('a.b', 1);
  await P.pickGrant('a.b', '1');
  await P.revokeGrant('a.b', 0);
  await P.revokeGrant('a.b');
  await P.scan('a.b');
  await P.importItems('a.b', ['k1', 2, 'k2']);
  await P.importItems('a.b', 'junk');
  await P.cancelImport('a.b');
  await P.importState(5);
  assert.deepEqual(calls, [
    { id: 'a.b', m: 'pluginGrantList' }, { id: 'a.b', index: 1, m: 'pluginGrantPick' },
    { id: 'a.b', index: -1, m: 'pluginGrantPick' }, { id: 'a.b', index: 0, m: 'pluginGrantRevoke' },
    { id: 'a.b', m: 'pluginGrantRevoke' }, { id: 'a.b', m: 'pluginImportScan' },
    { id: 'a.b', keys: ['k1', 'k2'], m: 'pluginImportRun' }, { id: 'a.b', keys: [], m: 'pluginImportRun' },
    { id: 'a.b', m: 'pluginImportCancel' }, { id: '', m: 'pluginImportState' },
  ]);
});
