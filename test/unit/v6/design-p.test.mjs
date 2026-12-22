// DESIGN-P (2.1.x UI review, Ryan's picks): the pure parts.
//   UI-2  a new song has only the instruments it uses; "+ Add instrument" fills the first empty place after the last
//         instrument (a stored empty slot, hidden), else appends; factory songs keep their 4 places (the 1.x songs).
//   UI-4  the reverb is "Room" on screen; the preset that was "Room" is "Small room"; stored ids / paths unchanged.
//   UI-5  Edit › Song's readout says "Band hears / you play", as Perform's Key button.
//   UI-11 / UI-27  the phone / browser remote below full access hides the song bar's Tap (a tempo write); Control
//         also hides the Notes module's Edit (the Charts & notes level writes notes, D52).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { blankSong, FACTORY_SONGS } from '../../../app/js/presets.js';
import { SPACE_PRESETS } from '../../../app/js/shared/fx-presets.js';
import { PARAMS, MAX_SLOTS } from '../../../app/js/shared/params.js';
import { describeSlot } from '../../../app/js/shared/smart-controls.js';
import { addPlace } from '../../../app/js/views/v6/strips-row.js';
import { transposeText } from '../../../app/js/views/edit/panels/song.js';
import { CONTROL_HIDDEN, CONTROL_ONLY_HIDDEN } from '../../../app/remote/full/layout.js';

const mkStore = () => createStore({ storage: memoryStorage(), warn: () => {}, requestIdle: null, autoFlush: false });

test('UI-2: a new song has its two instruments and no empty places', () => {
  const b = blankSong();
  assert.equal(b.patch.slots.length, 2);
  assert.ok(b.patch.slots.every(Boolean));
  const store = mkStore();
  const id = store.addSong();
  assert.deepEqual(store.get().songs[id].patch.slots.map((s) => !!s), [true, true]);
  assert.equal(store.get().songs[id].patch.modWheel.target, 'slots.1.gain', 'the wheel still drives the pad');
});

test('UI-2: factory songs keep their 4 places (the 1.x songs; Perform hides the empty ones)', () => {
  for (const s of FACTORY_SONGS) assert.equal(s.patch.slots.length, 4, s.id);
});

test('UI-2: addPlace: the first empty place after the last instrument, else a new one, else full', () => {
  const sl = (...xs) => ({ patch: { slots: xs.map((x) => (x ? { instrument: { type: 'synth', id: 'x' } } : null)) } });
  assert.deepEqual(addPlace(sl(1, 1, 0, 0)), { index: 2, append: false });
  // an empty place before an instrument stays put (Prayer Wash's first place): the new one goes after the pad
  assert.deepEqual(addPlace(sl(0, 1, 0, 0)), { index: 2, append: false });
  assert.deepEqual(addPlace(sl(0, 1)), { index: 2, append: true });
  assert.deepEqual(addPlace(sl(1, 0, 1)), { index: 3, append: true });
  assert.deepEqual(addPlace(sl(0)), { index: 0, append: false });
  assert.equal(addPlace(sl(...Array(MAX_SLOTS).fill(1))), -1);
  assert.deepEqual(addPlace(sl(...Array(MAX_SLOTS - 1).fill(1), 0)), { index: MAX_SLOTS - 1, append: false });
});

test('UI-4: the reverb is "Room": the small preset is "Small room", ids and paths unchanged', () => {
  assert.deepEqual(SPACE_PRESETS.map((p) => p.name),
    ['Dry', 'Small room', 'Plate', 'Stage', 'Chapel', 'Hall', 'Cathedral', 'Ambient Wash', 'Shimmer']);
  assert.deepEqual(SPACE_PRESETS.map((p) => p.id), 
    ['dry', 'room', 'plate', 'stage', 'chapel', 'hall', 'cathedral', 'wash', 'shimmer']);
  assert.equal(PARAMS.find((p) => p.path === 'fx.reverb.returnGain').label, 'Room level');
  const slot = { instrument: { type: 'synth', id: 'warm-pad' }, sends: { reverb: 0.9 }, sustain: true };
  const words = describeSlot(slot, { name: 'Warm Pad' }, { role: 'pad' }).map((p) => (p.text ?? p)).join('');
  assert.match(words, /deep into the Room/);
});

test('UI-5: Edit › Song says "Band hears / you play", as Perform’s Key button', () => {
  assert.equal(transposeText({ playIn: 0, hearIn: 2, minor: false, transposeOctave: 0 }),
    'Band hears D · you play C (+2 semitones).');
  assert.equal(transposeText({ playIn: 7, hearIn: 7, minor: false, transposeOctave: 0 }),
    'Band hears G · you play G: no transpose.');
});

test('UI-11 / UI-27: the remote hides the song bar\'s Tap below full access, the notes Edit for Control', () => {
  assert.ok(CONTROL_HIDDEN.includes('[data-testid="v6-bpm-tap"]'));
  assert.ok(CONTROL_ONLY_HIDDEN.includes('[data-testid="v6-notes-edit"]'));
  assert.ok(!CONTROL_HIDDEN.includes('[data-testid="v6-notes-edit"]'), 'Charts & notes keeps the notes Edit');
});
