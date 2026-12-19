// Lane PL2: the Swift host's action lists (RigPluginManifest.swift RigPluginActions) are remote-ops.js's, and its
// allowlist is plugin-ops.js's. The manifest check and the session run in Swift; the page runs plugin-ops.js; a name
// added to remote-ops.js must be decided on in both places (PL1 review N9: an explicit allowlist).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIONS, PAGE_COMMANDS, HEAVY_OPS, HELPERS, MAC_ONLY_HELPERS, MAC_ONLY_SHELL,
} from '../../../app/js/shared/remote-ops.js';
import { PLUGIN_GRANTABLE, PLUGIN_EXCLUDED } from '../../../app/js/shared/plugin-ops.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const swift = fs.readFileSync(path.join(root, 'native/apple/Sources/Shared/RigPluginManifest.swift'), 'utf8');

/** The string literals of `static let <name>...= [ ... ]` (arrays and sets; for a dictionary, its keys). */
function swiftList(name) {
  const m = new RegExp(`static let ${name}: [^=]+= \\[([\\s\\S]*?)\\n {4}\\]`).exec(swift);
  assert.ok(m, `RigPluginActions.${name} not found`);
  const body = m[1].replace(/\/\/[^\n]*/g, '');
  if (/"\s*:/.test(body)) return [...body.matchAll(/"([^"]+)"\s*:/g)].map((x) => x[1]);
  return [...body.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}
const sorted = (a) => [...a].sort();

test('RigPluginActions.actions is remote-ops ACTIONS', () => {
  assert.deepEqual(swiftList('actions'), Object.keys(ACTIONS));
});

test('RigPluginActions.pageCommands is remote-ops PAGE_COMMANDS', () => {
  assert.deepEqual(swiftList('pageCommands'), Object.keys(PAGE_COMMANDS));
});

test('RigPluginActions.heavy is remote-ops HEAVY_OPS', () => {
  assert.deepEqual(sorted(swiftList('heavy')), sorted(HEAVY_OPS));
});

test('RigPluginActions.neverGrantable names HELPERS, MAC_ONLY_HELPERS and MAC_ONLY_SHELL (and set / op)', () => {
  const want = [...Object.keys(HELPERS), ...MAC_ONLY_HELPERS, ...MAC_ONLY_SHELL, 'set', 'op'];
  assert.deepEqual(sorted(swiftList('neverGrantable')), sorted(want));
});

test('the allowlist and the excluded names are the same in Swift and plugin-ops.js', () => {
  assert.deepEqual(sorted(swiftList('grantable')), sorted(PLUGIN_GRANTABLE));
  assert.deepEqual(sorted(swiftList('excluded')), sorted(Object.keys(PLUGIN_EXCLUDED)));
});

test('every ACTION and page command is either grantable or excluded, never both', () => {
  for (const n of new Set([...Object.keys(ACTIONS), ...Object.keys(PAGE_COMMANDS)])) {
    const g = PLUGIN_GRANTABLE.includes(n);
    const x = Object.hasOwn(PLUGIN_EXCLUDED, n);
    assert.ok(g !== x, `${n}: decide grantable or excluded (PL1 review N9)`);
  }
});

test('the allowlist is PL1\'s actionName enum (92cf504, review round 1 N9), in Swift and in plugin-ops.js', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'native/docs/plugin-api/manifest.schema.json'), 'utf8'));
  const msgs = JSON.parse(fs.readFileSync(path.join(root, 'native/docs/plugin-api/messages.schema.json'), 'utf8'));
  const names = schema.$defs.actionName.enum;
  assert.equal(names.length, 24);
  assert.deepEqual(sorted(msgs.$defs.actionName.enum), sorted(names));
  assert.deepEqual(sorted(PLUGIN_GRANTABLE), sorted(names));
  assert.deepEqual(sorted(swiftList('grantable')), sorted(names));
});
