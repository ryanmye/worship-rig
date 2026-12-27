// Rig 2.14: a plugin that is being got or put in place, and an update that waits (shared/plugin-update.js): the bars' lines,
// how much of its sounds would really come, what an update waits for, what is asked before Update now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isBusy, workText, soundsComing, waitText, stopText } from '../../../app/js/shared/plugin-update.js';
import { QUIET_MS, quietBlocks } from '../../../app/js/shared/quiet-moment.js';
import { stateOf, statusText } from '../../../app/js/shared/plugin-sheet.js';

test('bars: MB while it downloads, a word for each step after it, never "nothing"', () => {
  const t = (w) => [workText(w, 'Bells'), isBusy(w)];
  assert.deepEqual(t({ step: 'downloading', got: 42e6, total: 188e6, sounds: 0 }), ['Downloading Bells: 42 MB of 188 MB', false]);
  assert.deepEqual(t({ step: 'downloading', got: 0, total: 279e6, sounds: 91e6 }), ['Downloading Bells and its sounds, 279 MB…', false]);
  assert.deepEqual(t({ step: 'downloading', got: 5e6, total: 91e6, sounds: 91e6 }), ['Downloading Bells’s sounds: 5 MB of 91 MB', false]);
  assert.deepEqual(t({ step: 'downloading', got: 0, total: 0 }), ['Downloading Bells…', true]);
  // 2.14.1: how much of its sounds has to come isn't known yet
  assert.deepEqual(t({ step: 'downloading', got: 1e6, total: 92e6, sounds: 91e6, atMost: true }), ['Downloading Bells and its sounds: 1 MB of at most 92 MB', false]);
  assert.deepEqual(t({ step: 'downloading', got: 0, total: 92e6, sounds: 91e6, atMost: true }), ['Downloading Bells and its sounds, at most 92 MB…', false]);
  assert.deepEqual(t({ step: 'checking', got: 188e6, total: 188e6, sounds: 0 }), ['Unpacking and checking Bells…', true]);
  assert.deepEqual(t({ step: 'installing', total: 0 }), ['Installing Bells…', true]);
  assert.deepEqual(t(null), ['Getting Bells…', true], 'a host that doesn’t say');
});

test('sounds count only when they come: missing or older, not when they are here, unwanted or the user’s own', () => {
  const offer = { soundPack: { name: 'B', version: '1.3.0', size: 91 } };
  const here = (state, version, wanted = true) => ({ soundPack: { state, version, wanted, size: 91 } });
  assert.equal(soundsComing(offer, null), 91);
  assert.equal(soundsComing(offer, here('ready', '1.3.0')), 0);
  assert.equal(soundsComing(offer, here('waiting', '1.3.0')), 0);
  assert.equal(soundsComing(offer, here('ready', '1.2.0')), 91);
  assert.equal(soundsComing(offer, here('missing', '1.3.0')), 91);
  assert.equal(soundsComing(offer, here('missing', '1.3.0', false)), 0);
  assert.equal(soundsComing(offer, here('changed', '1.2.0')), 0);
  assert.equal(soundsComing({ ...offer, soundsToCome: 0 }, null), 0, 'the host knows better');
  assert.equal(soundsComing({}, null), 0);
});

test('a quiet moment: nobody plays, no drone, no recording, no plugin’s sound, not locked; unknown is not quiet', () => {
  const ok = { idleMs: QUIET_MS, droneOn: false, recording: false, sounds: false, locked: false };
  assert.deepEqual(quietBlocks(ok), []);
  assert.deepEqual(quietBlocks({ ...ok, idleMs: QUIET_MS - 1 }), ['played']);
  assert.deepEqual(quietBlocks({ idleMs: 0, droneOn: true, recording: true, sounds: true, locked: true }), ['locked', 'recording', 'drone', 'sounds', 'played']);
  for (const x of [null, {}, { ...ok, idleMs: undefined }]) assert.deepEqual(quietBlocks(x), ['unknown']);
});

test('an update that waits says for what, and what to do', () => {
  const w = (...x) => waitText('1.9.0', x, 'Bells').replace('Version 1.9.0 has been downloaded. ', '');
  assert.equal(w(), 'It will be installed in a moment.');
  assert.equal(w('unknown'), 'It will be installed in a moment.');
  assert.equal(w('window'), 'It will be installed by itself once its window is closed. To install it now, choose Update now.');
  assert.equal(w('played', 'drone', 'recording'), 'It will be installed by itself once the recording has ended, the drone is off and nobody has '
    + 'played for two minutes. To install it now, choose Update now.');
  assert.equal(w('sounds', 'plays'), 'It will be installed by itself once Bells has stopped playing. To install it now, choose Update now.');
  assert.match(w('sounds'), /the other plugin has stopped playing/);
  assert.equal(w('locked'), 'It will be installed by itself once Perform is unlocked.');
});

test('Update now asks only when something would be interrupted', () => {
  const on = { state: 'running' };
  assert.equal(stopText(on, [], 'Bells'), null);
  assert.equal(stopText(on, ['played'], 'Bells'), null, 'nothing sounds any more');
  assert.equal(stopText({ state: 'stopped' }, ['window', 'drone'], 'Bells'), null, 'it isn’t on: nothing stops');
  assert.equal(stopText(on, ['window'], 'Bells'), 'Bells will stop for a moment and then start again. Its window will close.');
  assert.equal(stopText(on, ['plays', 'recording'], 'Bells'), 'Bells will stop for a moment and then start again. What it is playing will end. '
    + 'The recording will go on.');
  assert.match(stopText(on, ['drone'], 'Bells'), /Everything else will keep playing\.$/);
});

test('a plugin that is on and silent: "On" and "Not playing", never "Running" beside "Stopped"', () => {
  assert.equal(stateOf({ state: 'running', enabled: true }).text, 'On');
  // switched on, but not running: neither word of a silent one
  assert.equal(stateOf({ state: 'stopped', enabled: true, kind: 'integration' }).text, 'Not running');
  assert.equal(stateOf({ state: 'stopped', enabled: true, kind: 'importer' }).text, 'Ready');
  const s = (text, permissions = { play: true }) => statusText({ status: { state: 'ok', text }, permissions });
  assert.equal(s('Stopped'), 'Not playing');
  assert.equal(s('Stopped: Panic'), 'Not playing: Panic');
  assert.equal(s('Playing · slow'), 'Playing · slow');
  assert.equal(s('Stopped', { notify: true }), 'Stopped', 'one that plays nothing means something else');
  assert.equal(statusText({ status: { state: 'ok', text: '' } }), 'ok');
});

test('main.js loads the quiet moment alone, nothing of the plugins’ pages with it (self-test plugins-off)', () => {
  assert.doesNotMatch(fs.readFileSync(new URL('../../../app/js/shared/quiet-moment.js', import.meta.url), 'utf8'), /^import /m);
  assert.doesNotMatch(fs.readFileSync(new URL('../../../app/js/main.js', import.meta.url), 'utf8'), /^import [^;]*plugin-(update|sheet)\.js/m);
});
