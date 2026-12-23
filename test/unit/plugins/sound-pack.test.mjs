// PLUGSOUNDS (D96): what Settings says of the sampled sounds a plugin brings (js/shared/plugin-sheet.js): the permission
// sheet's line, and the plugin's page in every state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packAsk, packLine, sizeText } from '../../../app/js/shared/plugin-sheet.js';

const P = { name: 'Moods sounds', version: '1.1.0', size: 154784416, bytes: 161447702, state: 'missing', can: true, why: null };
const at = (o) => ({ ...P, ...o });

test('the sheet: one line with the size, and a choice only when something would come', () => {
  assert.equal(packAsk(null), null);
  assert.deepEqual(packAsk(P), { text: 'Bring its own sounds, 155 MB, into My Samples', asks: true });
  assert.deepEqual(packAsk(at({ state: 'old' })), { text: 'Bring its own sounds up to date, 155 MB, in My Samples', asks: true });
  assert.equal(packAsk(at({ state: 'ready' })).asks, false);
  assert.match(packAsk(at({ state: 'changed' })).text, /stay as they are/);
  assert.equal(packAsk(at({ can: false })), null, 'nowhere to get them from');
});

test('the page: each state in words, with the one button that helps', () => {
  const line = (o, auto = true) => packLine(at(o), auto);
  assert.deepEqual([line({}).action, line({}).label], ['get', 'Get its sounds (155 MB)']);
  assert.equal(line({ can: false }).action, undefined);
  assert.equal(line({ state: 'ready' }).action, undefined);
  assert.equal(line({ state: 'getting' }).action, undefined);
  assert.equal(line({ state: 'waiting' }).action, undefined);
  assert.equal(line({ state: 'changed' }).action, 'replace');
  assert.match(line({ state: 'old' }).text, /brought up to date by itself/);
  assert.doesNotMatch(line({ state: 'old' }, false).text, /by itself/);
  const failed = line({ why: 'the server answered HTTP 503' });
  assert.deepEqual([failed.text, failed.bad, failed.label], ['Its sounds didn’t come: the server answered HTTP 503.', true, 'Try again']);
  assert.match(line({ state: 'old', why: 'x' }).text, /The ones it has stay/);
});

test('text from the plugin is cleaned, sizes are round', () => {
  assert.doesNotMatch(packLine(at({ state: 'ready', name: 'a‮b' }), true).text, /‮/);
  assert.deepEqual([1, 155e6, 2.34e9].map(sizeText), ['1 MB', '155 MB', '2.3 GB']);
});
