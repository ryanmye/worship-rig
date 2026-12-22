// PLAYNOTES (Rig 2.2, plugin API 1.1 `play`): Swift checks a plugin's play.notes before the main page does, with the
// same numbers (native/apple/Sources/Shared/RigPluginPlayPolicy.swift ↔ app/js/shared/plugin-play.js PLAY_CAPS).
// Read from the Swift source, so the two can't drift on a Linux box without Swift either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAY_CAPS } from '../../../app/js/shared/plugin-play.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const swift = fs.readFileSync(path.join(root, 'native/apple/Sources/Shared/RigPluginPlayPolicy.swift'), 'utf8');
const lets = Object.fromEntries([...swift.matchAll(/static let (\w+) = (-?[0-9.]+)\b/g)]
  .map((m) => [m[1], Number(m[2])]));

test('Swift and the page agree on every play cap they both check', () => {
  const both = ['eventsPerCall', 'notesPerSecond', 'maxSounding', 'velMax', 'underVelMax', 'aheadSec', 'durMin',
    'durMax', 'noteMin', 'noteMax', 'pendingMax', 'placeMax', 'fadeMax', 'levelMax',
    'levelSecMin', 'levelSecMax', 'cutMin', 'cutMax'];
  for (const k of both) assert.equal(lets[k], PLAY_CAPS[k], k);
  const keys = /static let eventKeys: Set<String> = \[([^\]]*)\]/.exec(swift)[1].match(/"(\w+)"/g)
    .map((s) => s.slice(1, -1)).sort();
  assert.deepEqual(keys, ['at', 'dur', 'fade', 'note', 'place', 'spot', 'vel']);
});
